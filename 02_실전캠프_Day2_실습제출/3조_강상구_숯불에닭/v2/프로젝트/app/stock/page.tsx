"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Notice } from "@/components/ui";
import { unitLabel } from "@/lib/costing/purchases";
import { countedQuantity } from "@/lib/costing/stock";
import { monthLabel } from "@/lib/month";
import { enqueue, loadQueue, overlay, settle, storeQueue, type Queue } from "@/lib/stockQueue";
import { GROUPS, parseCount, type ShareEntry, type ShareItem } from "@/lib/stockShare";
import { STATE_TEXT, staffDone, staffOpen, staffSave, type StaffSheet } from "@/lib/stockShareRemote";

// 직원용 월말 재고조사 (폰). 장부 저장소도 로그인도 쓰지 않는다 — 품목 이름과 수량만 오간다.
const PW = "sootdak-stock-pw"; // 탭을 닫으면 지워지는 sessionStorage 에만
const WHO = "sootdak-stock-who";
const show = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Row({ item, entry, waiting, onChange }: { item: ShareItem; entry?: ShareEntry; waiting: boolean; onChange: (e: ShareEntry) => void }) {
  const [packs, setPacks] = useState(show(entry?.packs));
  const [units, setUnits] = useState(show(entry?.units));
  const u = unitLabel(item.unit);
  const p = item.packSize ? parseCount(packs) : null;
  const n = parseCount(units);
  const bad = p === "bad" || n === "bad";
  const total = p === "bad" || n === "bad" ? null : countedQuantity({ itemId: item.id, packs: p, units: n }, item.packSize);
  const commit = () => {
    if (p === "bad" || n === "bad") return;
    if (p === (entry?.packs ?? null) && n === (entry?.units ?? null)) return;
    onChange({ itemId: item.id, packs: p, units: n });
  };
  // 적고 바로 폰을 꺼도 남게 — 칸을 안 벗어나도 1초 뒤 저장한다
  useEffect(() => {
    const t = setTimeout(commit, 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packs, units]);
  const cls = "field num !w-20 px-2 py-2 text-right text-lg";
  return (
    <li className={`py-3 ${entry ? "" : "bg-amber-50"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">{item.name}</span>
        <span className="shrink-0 text-xs font-semibold">
          {bad ? <span className="text-red-700">숫자만 적어 주세요</span> : !entry && !waiting ? <span className="text-amber-700">안 셌어요</span> : waiting ? <span className="text-amber-700">아직 못 보냄</span> : <span className="text-emerald-700">저장됨</span>}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-stone-600">
        {item.packSize && (
          <>
            <input aria-label={`${item.name} ${item.packName}`} inputMode="decimal" className={cls} value={packs} onChange={(e) => setPacks(e.target.value)} onBlur={commit} />
            <span>{item.packName} +</span>
          </>
        )}
        <input aria-label={`${item.name} 낱개`} inputMode="decimal" className={cls} value={units} onChange={(e) => setUnits(e.target.value)} onBlur={commit} />
        <span>{u}</span>
        {total !== null && item.packSize && <b className="num">= {total}{u}</b>}
      </div>
      {item.packSize && <p className="mt-0.5 text-xs text-stone-400">1{item.packName} = {item.packSize}{u}</p>}
    </li>
  );
}

export default function StaffStockPage() {
  const [pw, setPw] = useState("");
  const [who, setWho] = useState("");
  const [sheet, setSheet] = useState<StaffSheet | null>(null);
  const [entries, setEntries] = useState<Record<string, ShareEntry>>({});
  const [queue, setQueue] = useState<Queue>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [missingIds, setMissingIds] = useState<Set<string>>(new Set()); // 누른 순간의 목록 — 적자마자 줄이 사라지지 않게
  const [done, setDone] = useState(false);
  const q = useRef<Queue>({});
  const sending = useRef(false);
  const auth = useRef({ pw: "", who: "", month: "" });

  useEffect(() => {
    try {
      setWho(window.localStorage.getItem(WHO) ?? "");
      setPw(window.sessionStorage.getItem(PW) ?? "");
    } catch {}
  }, []);

  const putQueue = useCallback((next: Queue) => {
    q.current = next;
    setQueue(next);
    if (!storeQueue(auth.current.month, next)) setMsg("이 폰에는 임시로 저장할 수 없어요. 다 보내질 때까지 창을 닫지 마세요.");
  }, []);

  const flush = useCallback(async () => {
    if (sending.current || !auth.current.month) return;
    sending.current = true;
    try {
      for (;;) {
        const next = Object.values(q.current)[0];
        if (!next) break;
        const r = await staffSave(auth.current.pw, auth.current.month, next, auth.current.who);
        if (r.state === "invalid") {
          // 품목표에서 빠진 품목 등 — 이 줄 때문에 뒤의 줄이 막히지 않게 빼고 알린다
          putQueue(settle(q.current, next));
          setEntries((m) => {
            const { [next.itemId]: _gone, ...rest } = m;
            return rest;
          });
          setMsg("저장할 수 없는 품목이 하나 있었어요. 새로 열어 확인해 주세요.");
          continue;
        }
        if (r.state !== "ok") {
          setMsg(STATE_TEXT[r.state]);
          if (r.state === "wrong") setSheet(null); // 비밀번호가 바뀌었다 — 적은 것은 폰에 남는다
          break;
        }
        putQueue(settle(q.current, next));
        setMsg("");
      }
    } catch (e) {
      setMsg(errText(e));
    } finally {
      sending.current = false;
    }
  }, [putQueue]);

  useEffect(() => {
    if (!sheet) return;
    const t = setInterval(() => void flush(), 10_000);
    const on = () => void flush();
    window.addEventListener("online", on);
    return () => {
      clearInterval(t);
      window.removeEventListener("online", on);
    };
  }, [sheet, flush]);

  async function open() {
    setBusy(true);
    setMsg("");
    try {
      const r = await staffOpen(pw);
      if (r.state !== "ok" || !r.month || !r.items) return setMsg(STATE_TEXT[r.state]);
      const name = who.trim();
      try {
        window.sessionStorage.setItem(PW, pw);
        window.localStorage.setItem(WHO, name);
      } catch {}
      auth.current = { pw, who: name, month: r.month };
      const saved = loadQueue(r.month);
      // 지금 품목표에서 빠진 품목은 보낼 수 없으니 버린다
      q.current = Object.fromEntries(Object.entries(saved).filter(([id]) => r.items!.some((i) => i.id === id)));
      setQueue(q.current);
      setEntries(overlay(r.entries ?? [], q.current));
      setDone(r.status === "done");
      setSheet({ month: r.month, items: r.items, status: r.status ?? "open", entries: r.entries ?? [] });
      void flush();
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function change(e: ShareEntry) {
    setEntries((m) => ({ ...m, [e.itemId]: e }));
    putQueue(enqueue(q.current, e));
    void flush();
  }

  if (!sheet)
    return (
      <form
        className="card space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void open();
        }}
      >
        <h1 className="text-lg font-bold">월말 재고조사</h1>
        <label className="block text-sm">
          이름
          <input className="field mt-1 w-full" maxLength={20} value={who} onChange={(e) => setWho(e.target.value)} />
        </label>
        <label className="block text-sm">
          비밀번호
          <input type="password" autoComplete="off" className="field mt-1 w-full" maxLength={64} value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {msg && <Notice tone="error">{msg}</Notice>}
        <button className="btn-primary w-full" disabled={busy || !pw || !who.trim()}>
          {busy ? "여는 중…" : "시작하기"}
        </button>
      </form>
    );

  const isCounted = (id: string) => !!entries[id] && (entries[id].packs !== null || entries[id].units !== null);
  const counted = sheet.items.filter((i) => isCounted(i.id)).length;
  const pending = Object.keys(queue).length;
  const left = sheet.items.length - counted;

  async function finish() {
    if (left > 0 && !window.confirm(`안 센 품목이 ${left}개 있어요. 그래도 끝낼까요?`)) return;
    setBusy(true);
    try {
      const r = await staffDone(auth.current.pw, sheet!.month, auth.current.who);
      if (r.state === "ok") setDone(true);
      setMsg(STATE_TEXT[r.state]);
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="sticky top-0 z-10 space-y-2 rounded-xl bg-white p-3 shadow">
        <div className="flex items-baseline justify-between">
          <h1 className="font-bold">{monthLabel(sheet.month)} 말 재고</h1>
          <span className="num text-sm font-bold">{sheet.items.length}개 중 {counted}개 셌음</span>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={onlyMissing}
            onChange={(e) => {
              setMissingIds(new Set(sheet.items.filter((i) => !isCounted(i.id)).map((i) => i.id)));
              setOnlyMissing(e.target.checked);
            }}
          />
          안 센 것만 보기
        </label>
        {pending > 0 && <p className="text-xs font-semibold text-amber-700">아직 못 보낸 것 {pending}개 — 폰에 있어요. 자동으로 다시 보내요.</p>}
        {msg && <Notice tone="error">{msg}</Notice>}
      </div>
      <Notice tone="info">없으면 0을 적어 주세요. 빈칸은 “안 셌음”이에요. 적으면 바로 저장돼요.</Notice>
      {GROUPS.map((g) => {
        const list = sheet.items.filter((i) => i.group === g.label && (!onlyMissing || missingIds.has(i.id)));
        if (!list.length) return null;
        return (
          <section key={g.key} className="card">
            <h2 className="text-sm font-bold text-stone-500">{g.label}</h2>
            <ul className="divide-y divide-stone-100">
              {list.map((i) => (
                <Row key={i.id} item={i} entry={isCounted(i.id) ? entries[i.id] : undefined} waiting={!!queue[i.id]} onChange={change} />
              ))}
            </ul>
          </section>
        );
      })}
      {done && <Notice tone="ok">다 셌다고 사장님께 알렸어요. 마감 전까지는 더 고칠 수 있어요.</Notice>}
      <button className="btn-primary w-full" disabled={busy || pending > 0} onClick={() => void finish()}>
        {pending > 0 ? "보내는 중이라 잠시 기다려 주세요" : done ? "다시 「다 셌어요」 보내기" : "다 셌어요"}
      </button>
    </div>
  );
}
