"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Notice } from "@/components/ui";
import { useSession } from "@/components/useSession";
import type { Purchase } from "@/lib/costing/purchases";
import { unitLabel } from "@/lib/costing/purchases";
import { countedQuantity, guessPackSizes } from "@/lib/costing/stock";
import type { Item, StockCount, StockCountLine } from "@/lib/costing/types";
import { monthLabel } from "@/lib/month";
import { buildSheet, compareStaff, parseCount, type CompareRow } from "@/lib/stockShare";
import { ownerLoad, ownerSend, ownerSetPassword, ownerSetStatus, type OwnerSheet } from "@/lib/stockShareRemote";

// 직원 재고조사 — 사장님 쪽. 직원이 센 것은 여기서 고른 줄만 장부에 들어간다.
const STAFF_URL = process.env.NEXT_PUBLIC_STAFF_STOCK_URL || "https://sootdak-ledger-private.vercel.app/stock";
const FLAG = { zero: "지난달엔 있었는데 0", big: "지난달의 3배 넘음", small: "지난달의 3분의 1 미만" };
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

type Draft = CompareRow & { p: string; n: string };

export default function StockSharePanel({ month, items, purchases, count, prev, onApply }: {
  month: string;
  items: Item[];
  purchases: Purchase[];
  count: StockCount | null;
  prev: StockCount | null;
  onApply: (picks: StockCountLine[]) => Promise<void>;
}) {
  const { session, ready } = useSession(true);
  const [remote, setRemote] = useState<OwnerSheet | null>(null);
  const [rows, setRows] = useState<Draft[] | null>(null);
  const [info, setInfo] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  const alive = useRef(true); // 달을 바꾸면 이 칸이 새로 만들어진다(key=month) — 늦게 온 결과는 버린다

  useEffect(() => {
    alive.current = true;
    if (session) ownerLoad(month).then((r) => alive.current && setRemote(r)).catch((e) => alive.current && setMsg({ tone: "error", text: e.message }));
    return () => {
      alive.current = false;
    };
  }, [session, month]);

  async function run(f: () => Promise<string>) {
    setBusy(true);
    setMsg(null);
    try {
      const text = await f();
      if (alive.current && text) setMsg({ tone: "ok", text });
    } catch (e) {
      if (alive.current) setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const refresh = async () => {
    const r = await ownerLoad(month);
    if (alive.current) setRemote(r);
    return r;
  };
  const packSizes = guessPackSizes(purchases);

  if (!ready) return null;
  if (!session)
    return (
      <Notice tone="info">
        직원 재고조사를 쓰려면 먼저 <Link className="underline" href="/phone">폰 보기</Link>에서 로그인해 주세요.
      </Notice>
    );

  const send = () =>
    run(async () => {
      const sheet = buildSheet(items, packSizes);
      if (!sheet.length) throw new Error("세는 품목이 없어요.");
      await ownerSend(month, sheet);
      await refresh();
      return `${monthLabel(month)} 품목 ${sheet.length}개를 보냈어요. 단가·금액은 안 보냈어요.`;
    });
  const fetchRows = () =>
    run(async () => {
      const r = await refresh();
      if (!alive.current) return "";
      if (!r) throw new Error("아직 이 달 품목표를 보내지 않았어요.");
      const c = compareStaff({ items, sheet: r.items, entries: r.entries, current: count, prev, packSizes });
      setRows(c.rows.map((x) => ({ ...x, p: x.packs === null ? "" : String(x.packs), n: x.units === null ? "" : String(x.units) })));
      setInfo(`직원이 센 품목 ${r.entries.length} / ${r.items.length}개 · 장부와 같은 것 ${c.same}개${c.unknown.length ? ` · 지금 장부에서 안 세거나 단위가 바뀐 품목: ${c.unknown.join(", ")}` : ""}`);
      return "";
    });
  const edit = (id: string, patch: Partial<Draft>) => setRows((rs) => rs?.map((r) => (r.itemId === id ? { ...r, ...patch } : r)) ?? null);

  async function apply() {
    const picked = (rows ?? []).filter((r) => r.selected);
    const lines: StockCountLine[] = [];
    for (const r of picked) {
      const p = r.size ? parseCount(r.p) : r.p.trim() ? "bad" : null;
      const n = parseCount(r.n);
      if (p === "bad" || n === "bad" || (p === null && n === null)) return setMsg({ tone: "error", text: `${r.name}: 수량을 확인해 주세요.${r.size ? "" : " 박스 크기를 모르는 품목은 낱개로만 적어요."}` });
      lines.push({ itemId: r.itemId, packs: p, units: n });
    }
    const overwrite = picked.filter((r) => r.currentQty !== null);
    if (overwrite.length && !window.confirm(`장부에 이미 있는 ${overwrite.length}개를 직원이 센 값으로 바꿀까요?\n${overwrite.map((r) => r.name).join(", ")}`)) return;
    await run(async () => {
      await onApply(lines);
      setRows((rs) => rs?.filter((r) => !r.selected) ?? null);
      return `${lines.length}개를 ${monthLabel(month)} 말 재고에 넣었어요.`;
    });
  }

  const picked = rows?.filter((r) => r.selected).length ?? 0;
  const closed = remote?.status === "closed";
  return (
    <section className="space-y-2 rounded-xl border border-stone-200 p-3">
      <h3 className="text-sm font-bold">직원 재고조사</h3>
      <p className="text-xs text-stone-600">
        {!remote ? "이 달 품목표를 아직 안 보냈어요." : `${when(remote.sentAt)} 보냄 · ${closed ? "마감함" : remote.status === "done" ? `${remote.doneBy} 님이 다 셌어요 (${when(remote.doneAt!)})` : "세는 중"} · ${remote.entries.length} / ${remote.items.length}개`}
      </p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" disabled={busy || closed} onClick={() => void send()}>{remote ? "품목표 다시 보내기" : "직원에게 보내기"}</button>
        <button className="btn-primary" disabled={busy || !remote} onClick={() => void fetchRows()}>직원이 센 것 가져오기</button>
        <button className="btn-ghost" onClick={() => void run(async () => (await navigator.clipboard.writeText(STAFF_URL), `링크를 복사했어요: ${STAFF_URL}`))}>링크 복사</button>
        {remote && (
          <button
            className="btn-ghost"
            disabled={busy}
            onClick={() => void run(async () => (await ownerSetStatus(month, closed ? "open" : "closed"), await refresh(), closed ? "다시 열었어요." : "마감했어요. 직원은 더 고칠 수 없어요."))}
          >
            {closed ? "다시 열기" : "마감"}
          </button>
        )}
      </div>
      <form
        className="flex flex-wrap items-center gap-2 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await ownerSetPassword(pw);
            setPw("");
            return "직원 비밀번호를 바꿨어요.";
          });
        }}
      >
        <input type="password" autoComplete="new-password" aria-label="직원 비밀번호" placeholder="직원 비밀번호 (8자 이상)" className="field !w-52" maxLength={64} value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn-ghost" disabled={busy || pw.length < 8}>비밀번호 바꾸기</button>
      </form>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {rows && (
        <>
          <p className="text-xs text-stone-600">{info}</p>
          {rows.length === 0 ? (
            <Notice tone="ok">장부에 새로 넣을 것이 없어요.</Notice>
          ) : (
            <>
              <ul className="divide-y divide-stone-100">
                {rows.map((r) => {
                  const u = unitLabel(r.unit);
                  const p = parseCount(r.p);
                  const n = parseCount(r.n);
                  const q = p === "bad" || n === "bad" ? null : countedQuantity({ itemId: r.itemId, packs: p, units: n }, r.size);
                  return (
                    <li key={r.itemId} className={`py-2 text-xs ${r.flag || r.packChanged ? "bg-amber-50" : ""}`}>
                      <label className="flex items-center gap-2 text-sm font-semibold">
                        <input type="checkbox" checked={r.selected} onChange={(e) => edit(r.itemId, { selected: e.target.checked })} />
                        {r.name}
                        <span className="text-xs font-normal text-stone-500">{r.countedBy}</span>
                      </label>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-stone-600">
                        <span>지난달 {r.prevQty ?? "—"} · 장부 {r.currentQty ?? "—"} · <b>직원 {r.staffQty}{u}</b> → 넣을 값</span>
                        {(r.size || r.p) && (
                          <>
                            <input aria-label={`${r.name} 넣을 ${r.packName}`} inputMode="decimal" className="field num !w-14 px-1.5 py-1 text-right" value={r.p} onChange={(e) => edit(r.itemId, { p: e.target.value })} />
                            <span>{r.packName} +</span>
                          </>
                        )}
                        <input aria-label={`${r.name} 넣을 낱개`} inputMode="decimal" className="field num !w-16 px-1.5 py-1 text-right" value={r.n} onChange={(e) => edit(r.itemId, { n: e.target.value })} />
                        <span>{u} {q !== null && <b>= {q}{u}</b>}</span>
                      </div>
                      {r.flag && <p className="font-semibold text-amber-800">{FLAG[r.flag]}</p>}
                      {r.packChanged && <p className="font-semibold text-amber-800">1{r.packName} 크기가 {r.sentSize ?? 1}{u} → {r.size ?? 1}{u}로 바뀌었어요. 넣을 값을 확인해 주세요.</p>}
                    </li>
                  );
                })}
              </ul>
              <button className="btn-primary" disabled={busy || !picked} onClick={() => void apply()}>고른 {picked}개 장부에 넣기</button>
            </>
          )}
        </>
      )}
    </section>
  );
}
