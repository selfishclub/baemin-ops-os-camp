"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog, MoneyInput, Notice } from "@/components/ui";
import { newId } from "@/lib/classify";
import { ITEMS_KEY, type Item } from "@/lib/costing/types";
import { RECEIPT_EXEMPT_KEY, cardPayee, emptyExempt, matchCardReceipts, type ReceiptExempt } from "@/lib/costing/receiptMatch";
import { SAMPLE_PURCHASES, SAMPLE_PURCHASES_MONTH } from "@/lib/costing/samplePurchases";
import type { Transaction } from "@/lib/types";
import {
  PURCHASES_KEY_PREFIX,
  PURCHASE_CATEGORIES,
  applyPurchaseToItems,
  guessItemQty,
  lineUnitCost,
  purchaseSupply,
  purchaseTotal,
  summarizePurchases,
  unitLabel,
  type Purchase,
  type PurchaseCategory,
  type PurchaseLine,
} from "@/lib/costing/purchases";
import { LiquorParseError, liquorBrands, liquorDayToPurchase, newLiquorItems, parseLiquorLedgerGrid, type LiquorLedger } from "@/lib/costing/liquorLedger";
import { ReceiptSheetError, linkableCategory, parseReceiptSheets, receiptDiscount, receiptTotal, sheetReceiptToPurchase, toPurchaseCategory, type SheetReceipt } from "@/lib/costing/receiptSheet";
import { LIQUOR_PROMPT, parseLiquorText } from "@/lib/costing/liquorText";
import { txFromPurchase } from "@/lib/costing/purchaseToTx";
import { RECEIPT_PROMPT, learnLinks, matchItem, parseReceiptText, toPurchaseLine, type LearnedLinks } from "@/lib/costing/receiptText";
import { todayStr } from "@/lib/daily";
import { num, won } from "@/lib/format";
import { monthLabel, nextMonth, prevMonth } from "@/lib/month";
import { checkPurchases } from "@/lib/costing/purchaseChecks";
import { countPhotosByOwner, deletePhotosOf, getPhotoBlob, hasLockedPhotos, listPhotos, photosAvailable, type PhotoMeta } from "@/lib/photos";
import PhotoStrip from "@/components/PhotoStrip";
import { missingPhotos } from "@/lib/costing/missingPhotos";
import { getStore, type BatchOp } from "@/lib/storage";

// 매입 영수증 — 마트·거래처 영수증을 품목별로 적고, 품목에 연결하면 기준단가가 최근 매입가로 바뀐다.
const LIQUOR_VENDOR_KEY = "liquor_vendor"; // 주류 도매상 이름 (한 번 적으면 다음에도)
export const LIQUOR_BALANCE_KEY = "liquor_balance"; // 주류 채권잔액 (영수증에 찍힌 아직 안 낸 외상)
export interface LiquorBalance {
  date: string;
  amount: number;
}
const emptyLine = (): PurchaseLine => ({ name: "", unitPrice: 0, qty: 1, amount: 0, category: "원재료비", itemId: null, itemQty: 0 });

export default function PurchaseSection({ month, items, onItemsChange }: { month: string; items: Item[]; onItemsChange: () => Promise<void> }) {
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [pastPurchases, setPastPurchases] = useState<Purchase[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Purchase | null>(null);
  const [editingIsNew, setEditingIsNew] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [viewing, setViewing] = useState<Purchase | null>(null);
  const [photoCounts, setPhotoCounts] = useState<Record<string, number>>({});
  const [liquor, setLiquor] = useState<{ ledger: LiquorLedger; fileName: string; vendor: string } | null>(null);
  const [balance, setBalance] = useState<LiquorBalance | null>(null);
  const liquorRef = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<{ receipts: SheetReceipt[]; notes: string[]; fileName: string } | null>(null);
  const sheetRef = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState<Purchase | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "info" | "warn"; text: string } | null>(null);
  const [bankTxs, setBankTxs] = useState<Transaction[]>([]);
  const [exempt, setExempt] = useState<ReceiptExempt>(emptyExempt());
  const key = PURCHASES_KEY_PREFIX + month;

  // 이 달부터 이번 달까지의 매입 영수증 (기준단가를 바꿀 때 "더 최근에 산 기록"이 있는지 보려고)
  async function purchasesSince(fromMonth: string): Promise<Purchase[]> {
    const store = getStore();
    const out: Purchase[] = [];
    const last = todayStr().slice(0, 7) > fromMonth ? todayStr().slice(0, 7) : fromMonth;
    for (let m = fromMonth; m <= last; m = nextMonth(m)) out.push(...((await store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + m)) ?? []));
    return out;
  }

  async function load() {
    const list = (await getStore().getSetting<Purchase[]>(key)) ?? [];
    setPurchases(list.sort((a, b) => (a.date < b.date ? 1 : -1)));
    // 단가를 "평소"와 견주려면 지난 두 달치가 더 있어야 한다
    setPastPurchases(((await getStore().getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + prevMonth(month))) ?? []).concat((await getStore().getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + prevMonth(prevMonth(month)))) ?? []));
    setPhotoCounts(await countPhotosByOwner());
    setBankTxs(await getStore().listTransactions(month));
    setExempt({ ...emptyExempt(), ...((await getStore().getSetting<ReceiptExempt>(RECEIPT_EXEMPT_KEY)) ?? {}) });
    setBalance(await getStore().getSetting<LiquorBalance>(LIQUOR_BALANCE_KEY));
    setLoaded(true);
  }

  // 새 영수증을 만들다 취소하면 빈 사진만 치운다. 내용이 있는 사진이 붙었으면 취소하지 않고 저장을 부탁한다 (사진은 지우지 않는다)
  async function cancelEdit() {
    if (editing && editingIsNew && (await hasLockedPhotos(editing.id))) {
      setNote({ tone: "warn", text: "영수증 사진이 이미 붙어 있어서 취소하지 않았어요. 숫자를 넣고 「저장」해 주세요." });
      return;
    }
    if (editing && editingIsNew) await deletePhotosOf(editing.id);
    setEditing(null);
    setEditingIsNew(false);
    await load();
  }

  function startNew(prefill?: Partial<Purchase>) {
    setEditing({
      id: `pu_${newId().slice(0, 8)}`,
      date: month === todayStr().slice(0, 7) ? todayStr() : `${month}-01`,
      vendor: "",
      lines: [emptyLine(), emptyLine(), emptyLine()],
      discount: 0,
      ...prefill,
    });
    setEditingIsNew(true);
  }
  useEffect(() => {
    setLoaded(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  async function save(p: Purchase) {
    const clean: Purchase = { ...p, vendor: p.vendor.trim() || "거래처", lines: p.lines.filter((l) => l.name.trim() && l.amount > 0) };
    if (clean.lines.length === 0) {
      setNote({ tone: "warn", text: "품목을 한 줄 이상 넣어 주세요 (상품명과 금액)." });
      return;
    }
    const store = getStore();
    const next = [...purchases.filter((x) => x.id !== clean.id), clean];
    // 영수증 목록 · 품목 단가 · 통장 줄 분류를 한 번에 저장한다 — 셋 중 일부만 남지 않게
    const ops: BatchOp[] = [{ kind: "setting", key, value: next }];
    const applied = applyPurchaseToItems(items, clean, await purchasesSince(clean.date.slice(0, 7)));
    if (applied.updated.length) ops.push({ kind: "setting", key: ITEMS_KEY, value: applied.items });
    // 같은 지출을 통장에서 또 분류하지 않게, 짝이 맞는 체크카드 줄의 분류를 대신 채운다 (아직 분류 안 한 줄만)
    const filled = txFromPurchase(clean, bankTxs);
    if (filled) ops.push({ kind: "transactions", txs: [filled] });
    await store.batch(ops);
    if (applied.updated.length) await onItemsChange();
    setEditing(null);
    setEditingIsNew(false);
    await load();
    setNote({
      tone: "ok",
      text: `${clean.date.slice(5).replace("-", "/")} ${clean.vendor} ${won(purchaseTotal(clean))} 저장했어요.${applied.updated.length ? ` 기준단가 갱신: ${applied.updated.map((u) => `${u.name} ${num(u.from)}→${num(u.to)}`).join(", ")}` : ""}${filled ? ` 통장의 ${cardPayee(filled.payee)} ${won(filled.out)}도 “${filled.major} › ${filled.minor}”로 분류했어요.` : ""}`,
    });
  }

  // 쿠팡 온라인 주문처럼 종이 영수증이 없는 건 사진 없이 둔다 — 「사진 없는 영수증」 목록에서 빠진다
  async function waivePhoto(p: Purchase) {
    const next = purchases.map((x) => (x.id === p.id ? { ...x, noPhoto: true } : x));
    await getStore().saveSetting(key, next);
    await load();
    setNote({ tone: "info", text: `${p.date.slice(5).replace("-", "/")} ${p.vendor}는 사진 없이 둘게요. 고치기 창에서 다시 바꿀 수 있어요.` });
  }

  async function remove(p: Purchase) {
    setConfirmDelete(null);
    // 사진이 붙은 영수증은 지우지 않는다 — 줄을 지우면 사진(유일한 원본)이 어디에도 안 보이게 된다
    if (await hasLockedPhotos(p.id)) {
      setNote({ tone: "warn", text: `${p.date.slice(5).replace("-", "/")} ${p.vendor}에는 영수증 사진이 붙어 있어서 지우지 않았어요. 숫자가 틀렸으면 「고치기」로 고쳐 주세요.` });
      return;
    }
    await getStore().saveSetting(
      key,
      purchases.filter((x) => x.id !== p.id),
    );
    await deletePhotosOf(p.id);
    await load();
  }

  // 주류 도매상 매출원장 엑셀 → 입고일마다 매입 영수증
  async function readLiquorFile(file: File) {
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }) as never[][];
      const ledger = parseLiquorLedgerGrid(grid);
      const vendor = (await getStore().getSetting<string>(LIQUOR_VENDOR_KEY)) ?? "주류";
      setLiquor({ ledger, fileName: file.name, vendor });
    } catch (e) {
      setNote({ tone: "warn", text: e instanceof LiquorParseError ? e.message : "파일을 읽지 못했어요. 주류 도매상에서 받은 매출원장 엑셀인지 확인해 주세요." });
    } finally {
      if (liquorRef.current) liquorRef.current.value = "";
    }
  }

  // 주류 영수증에 찍힌 채권잔액 = 월말에 낼 외상. 가장 최근 것만 둔다.
  async function saveBalance(next: LiquorBalance) {
    const store = getStore();
    const now = await store.getSetting<LiquorBalance>(LIQUOR_BALANCE_KEY);
    if (now && now.date > next.date) return;
    await store.saveSetting(LIQUOR_BALANCE_KEY, next);
    setBalance(next);
  }

  async function saveLiquor(ledger: LiquorLedger, vendor: string, createItems: boolean) {
    const store = getStore();
    const v = vendor.trim() || "주류";
    let nextItems = items;
    const made = createItems ? newLiquorItems(ledger, items) : [];
    if (made.length) nextItems = [...items, ...made];
    // 달마다 나눠 저장 (같은 입고일은 id가 같아 바뀌기만 한다)
    const byMonth = new Map<string, Purchase[]>();
    for (const d of ledger.days) {
      if (d.lines.length === 0) continue;
      const p = liquorDayToPurchase(d, v, nextItems);
      const m = d.date.slice(0, 7);
      byMonth.set(m, [...(byMonth.get(m) ?? []), p]);
    }
    const updated = new Map<string, { name: string; from: number; to: number }>();
    for (const [m, list] of byMonth) {
      const k = PURCHASES_KEY_PREFIX + m;
      const old = (await store.getSetting<Purchase[]>(k)) ?? [];
      const ids = new Set(list.map((p) => p.id));
      await store.saveSetting(k, [...old.filter((p) => !ids.has(p.id)), ...list]);
    }
    const all = await purchasesSince([...byMonth.keys()].sort()[0]);
    for (const [, list] of byMonth) {
      // 오래된 입고일부터 반영해 마지막 기준단가 = 가장 최근 매입가 (더 최근에 산 기록이 있으면 그대로)
      for (const p of [...list].sort((a, b) => (a.date < b.date ? -1 : 1))) {
        const applied = applyPurchaseToItems(nextItems, p, all);
        nextItems = applied.items;
        for (const u of applied.updated) updated.set(u.name, { ...u, from: updated.get(u.name)?.from ?? u.from });
      }
    }
    if (made.length || updated.size) {
      await store.saveSetting(ITEMS_KEY, nextItems);
      await onItemsChange();
    }
    await store.saveSetting(LIQUOR_VENDOR_KEY, v);
    setLiquor(null);
    await load();
    const count = [...byMonth.values()].reduce((a, l) => a + l.length, 0);
    setNote({
      tone: "ok",
      text: `주류 입고 ${count}건 넣었어요 (술값 ${won(ledger.totals.subtotal)}, 보증금은 뺌).${made.length ? ` 새 품목 ${made.length}개: ${made.map((i) => i.name).join(", ")}.` : ""}${updated.size ? ` 병당 기준단가 갱신 ${updated.size}개.` : ""}`,
    });
  }

  // 영수증 정리 엑셀(폰 AI로 만든 품목별내역·영수증요약) → 영수증마다 매입 영수증
  async function readSheetFile(file: File) {
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const sheets = wb.SheetNames.map((name) => ({ name, grid: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null }) as never[][] }));
      const parsed = parseReceiptSheets(sheets);
      setSheet({ ...parsed, fileName: file.name });
    } catch (e) {
      setNote({ tone: "warn", text: e instanceof ReceiptSheetError ? e.message : "파일을 읽지 못했어요. 영수증을 정리한 엑셀인지 확인해 주세요." });
    } finally {
      if (sheetRef.current) sheetRef.current.value = "";
    }
  }

  async function saveSheet(picked: SheetReceipt[], link: boolean) {
    const store = getStore();
    let nextItems = items;
    const byMonth = new Map<string, Purchase[]>();
    for (const rc of picked) {
      const p = sheetReceiptToPurchase(rc, nextItems, link, learned);
      byMonth.set(rc.date.slice(0, 7), [...(byMonth.get(rc.date.slice(0, 7)) ?? []), p]);
    }
    const updated = new Map<string, { name: string; from: number; to: number }>();
    for (const [m, list] of byMonth) {
      const k = PURCHASES_KEY_PREFIX + m;
      const old = (await store.getSetting<Purchase[]>(k)) ?? [];
      const ids = new Set(list.map((p) => p.id));
      await store.saveSetting(k, [...old.filter((p) => !ids.has(p.id)), ...list]);
    }
    const all = await purchasesSince([...byMonth.keys()].sort()[0]);
    for (const [, list] of byMonth) {
      for (const p of [...list].sort((a, b) => (a.date < b.date ? -1 : 1))) {
        const applied = applyPurchaseToItems(nextItems, p, all);
        nextItems = applied.items;
        for (const u of applied.updated) updated.set(u.name, { ...u, from: updated.get(u.name)?.from ?? u.from });
      }
    }
    if (updated.size) {
      await store.saveSetting(ITEMS_KEY, nextItems);
      await onItemsChange();
    }
    setSheet(null);
    await load();
    setNote({
      tone: "ok",
      text: `영수증 ${picked.length}건 넣었어요 (${won(picked.reduce((a, r) => a + receiptTotal(r), 0))}).${updated.size ? ` 기준단가 갱신: ${[...updated.values()].map((u) => `${u.name} ${num(u.from)}→${num(u.to)}`).join(", ")}` : ""}`,
    });
  }

  // 훅은 조기 반환보다 위에 있어야 한다 (아래 `if (!loaded) return null` 다음에 두면 렌더마다 훅 수가 달라져 터진다)
  const issues = useMemo(() => checkPurchases(purchases, items, pastPurchases), [purchases, items, pastPurchases]);
  // 예전에 손으로 이어 둔 상품명 (석 달치) — 붙여넣기·엑셀로 들어오는 줄을 같은 품목에 잇는다
  const learned = useMemo(() => learnLinks([...pastPurchases, ...purchases]), [purchases, pastPurchases]);

  if (!loaded) return null;
  const summary = summarizePurchases(purchases);
  const noPhoto = missingPhotos(purchases, photoCounts);
  const itemName = (id: string) => items.find((i) => i.id === id)?.name ?? id;
  const itemUnit = (id: string) => items.find((i) => i.id === id)?.baseUnit ?? "ea";

  return (
    <>
      <section className="card space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-bold">
            매입 영수증 <span className="text-xs font-normal text-stone-500">{monthLabel(month)} · 품목별 입고</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <button className="btn-primary whitespace-nowrap px-3 py-1.5 text-xs" onClick={() => startNew()}>
              + 영수증 추가
            </button>
            <button className="btn-ghost whitespace-nowrap px-3 py-1.5 text-xs" onClick={() => setPasting(true)}>
              📋 텍스트로 붙여넣기
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-600">
          <span>엑셀로 한 번에:</span>
          <button className="underline hover:text-stone-700" onClick={() => sheetRef.current?.click()}>
            🧾 영수증 정리 엑셀
          </button>
          <input ref={sheetRef} type="file" accept=".xlsx,.xls" aria-label="영수증 정리 엑셀" className="hidden" onChange={(e) => e.target.files?.[0] && readSheetFile(e.target.files[0])} />
          <button className="underline hover:text-stone-700" onClick={() => liquorRef.current?.click()}>
            🍺 주류 매출원장
          </button>
          <input ref={liquorRef} type="file" accept=".xlsx,.xls" aria-label="주류 매출원장 엑셀" className="hidden" onChange={(e) => e.target.files?.[0] && readLiquorFile(e.target.files[0])} />
        </div>
        <details className="text-sm text-stone-700">
          <summary className="cursor-pointer text-sm font-semibold text-stone-600">? 어떻게 넣나 (누르면 펼쳐져요)</summary>
          <p className="mt-2">
            마트·거래처 영수증을 상품 줄 그대로 적어요. 줄을 <b>원가율 품목에 연결</b>하고 품목 단위 수량(특란 30구×5 = 150개)을 넣으면 그 품목의 <b>기준단가가 최근 매입가로 자동</b>으로 바뀌어요. 손익은 통장 기준이라 여기 금액은 손익에 따로 더하지 않아요.
          </p>
          <p className="mt-1.5">
            손으로 치기 번거로우면 <b>폰 클로드·챗GPT 앱에 영수증 사진</b>을 올려 글자로 받은 다음, “텍스트로 붙여넣기”에 그대로 붙이세요. 줄과 품목 연결까지 자동으로 채워집니다. 실물 사진은 영수증마다 붙여 두면 나중에 숫자와 나란히 볼 수 있어요.
          </p>
        </details>
        {note && <Notice tone={note.tone}>{note.text}</Notice>}

        {/* 넣을 때 자주 나는 실수를 장부가 먼저 잡는다 (2026-11-14 — 입력은 GPT가 하기도 해서 사람 눈을 못 믿는다) */}
        {issues.length > 0 && (
          <Notice tone="warn">
            <b>넣은 값 중 {issues.length}가지를 봐 주세요.</b>
            <ul className="mt-1.5 space-y-1">
              {issues.slice(0, 8).map((x, i) => (
                <li key={x.purchaseId + x.kind + (x.lineName ?? "") + i}>
                  <button className="text-left underline decoration-dotted" onClick={() => setEditing(purchases.find((p) => p.id === x.purchaseId) ?? null)}>
                    <b>
                      {x.date.slice(5)} {x.vendor}
                    </b>{" "}
                    — {x.message}
                  </button>
                </li>
              ))}
            </ul>
            {issues.length > 8 && <p className="mt-1 text-xs">… 그리고 {issues.length - 8}가지 더</p>}
          </Notice>
        )}

        {/* 숫자만 넣고 사진을 안 붙인 영수증 (2026-12-06 — 12/3 홈마트·으뜸·코카가 사진 없이 들어가 있었다) */}
        {photosAvailable() && noPhoto.length > 0 && (
          <Notice tone="warn">
            <b>📷 사진 없는 영수증 {noPhoto.length}장</b> — 숫자만 들어가 있어요. 사진·명세표 PDF를 붙여 두면 나중에 숫자와 나란히 맞춰 볼 수 있어요.
            <ul className="mt-1.5 space-y-1">
              {noPhoto.map((p) => (
                <li key={p.id} className="flex flex-wrap items-baseline gap-x-3">
                  <span className="num">
                    <b>
                      {p.date.slice(5).replace("-", "/")} {p.vendor}
                    </b>{" "}
                    {won(purchaseTotal(p))}
                  </span>
                  <button
                    className="font-semibold underline"
                    onClick={() => {
                      setEditing({ ...p, lines: p.lines.map((l) => ({ ...l })) });
                      setEditingIsNew(false);
                    }}
                  >
                    사진 붙이기
                  </button>
                  <button className="text-xs underline decoration-dotted" onClick={() => void waivePhoto(p)}>
                    종이 영수증 없음 (사진 없이 둠)
                  </button>
                </li>
              ))}
            </ul>
          </Notice>
        )}

        {purchases.length > 0 && (
          <div className="num flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-xl bg-stone-50 px-3 py-2 text-xs">
            <span className="whitespace-nowrap">
              <span className="text-xs text-stone-600">이 달 매입 </span>
              <b className="text-sm">{won(summary.total)}</b>
              <span className="text-xs text-stone-600"> · {summary.count}건</span>
            </span>
            <span className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-stone-600">
              {PURCHASE_CATEGORIES.filter((c) => summary.byCategory[c] > 0).map((c) => (
                <span key={c} className="whitespace-nowrap">
                  {c} <b className="text-stone-800">{won(summary.byCategory[c])}</b>
                </span>
              ))}
            </span>
          </div>
        )}

        {balance && (
          <p className="num rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-100">
            주류 외상(채권잔액) <b>{won(balance.amount)}</b> — {balance.date.slice(5).replace("-", "/")} 영수증 기준. 월말에 낼 돈이에요.
          </p>
        )}

        {purchases.length === 0 ? (
          <div className="space-y-2">
            <p className="text-xs text-stone-500">아직 영수증이 없어요. “+ 영수증 추가”로 넣어 보세요.</p>
            {month === SAMPLE_PURCHASES_MONTH && (
              <button
                className="btn-ghost text-xs"
                onClick={async () => {
                  await getStore().saveSetting(key, SAMPLE_PURCHASES);
                  await load();
                  setNote({ tone: "info", text: `가짜 예시 영수증 ${SAMPLE_PURCHASES.length}장을 넣었어요. 올리기 탭에 “가짜 9월 파일”도 올리면 아래에서 체크카드 결제와 맞춰 봐요.` });
                }}
              >
                가짜 예시 영수증 넣기 (시연용)
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-stone-100 text-sm">
            {purchases.map((p) => (
              // 메모가 길어도 금액·버튼이 아랫줄로 내려가지 않게 두 칸 표로 (금액은 늘 오른쪽 같은 자리)
              <li key={p.id} className="py-2">
                <div className="grid grid-cols-[minmax(0,1fr)_7rem_8.5rem] items-baseline gap-x-3">
                  <div className="min-w-0">
                    <p className="text-base font-bold text-stone-900">
                      {p.date.slice(5).replace("-", "/")} {p.vendor} <span className="num text-xs font-normal text-stone-500">{p.lines.length}줄</span>
                      {photoCounts[p.id] > 0 && <span className="num ml-1 rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-600">📷 {photoCounts[p.id]}</span>}
                      {photosAvailable() && !(photoCounts[p.id] > 0) && !p.noPhoto && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-normal text-amber-800">📷 없음</span>}
                    </p>
                    <p className="text-sm text-stone-600">
                      {p.lines
                        .slice(0, 4)
                        .map((l) => l.name)
                        .join(" · ")}
                      {p.lines.length > 4 ? " …" : ""}
                    </p>
                    {p.memo && <p className="text-xs text-stone-500">{p.memo}</p>}
                  </div>
                  <span className="num whitespace-nowrap text-right text-base font-bold">{won(purchaseTotal(p))}</span>
                  <span className="flex items-baseline justify-end gap-2 whitespace-nowrap text-sm">
                    <span className="flex items-baseline gap-2">
                      {photoCounts[p.id] > 0 && (
                        <button className="whitespace-nowrap text-stone-600 underline hover:text-stone-800" onClick={() => setViewing(p)}>
                          사진
                        </button>
                      )}
                      <button
                        className="whitespace-nowrap font-semibold text-orange-700 underline hover:text-orange-800"
                        onClick={() => {
                          setEditing({ ...p, lines: p.lines.map((l) => ({ ...l })) });
                          setEditingIsNew(false);
                        }}
                      >
                        고치기
                      </button>
                      <button className="whitespace-nowrap text-stone-500 underline hover:text-stone-700" onClick={() => setConfirmDelete(p)}>
                        지우기
                      </button>
                    </span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}

        {summary.byItem.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold text-stone-500">품목별 이 달 매입</p>
            <ul className="num grid grid-cols-1 gap-x-4 text-xs text-stone-700 sm:grid-cols-2">
              {summary.byItem.map((r) => (
                <li key={r.itemId} className="flex justify-between py-0.5">
                  <span>{itemName(r.itemId)}</span>
                  <span>
                    {fmtQty(r.qty)}
                    {unitLabel(itemUnit(r.itemId))} · {won(r.net)} · {num(Math.round(r.net / r.qty))}원/{unitLabel(itemUnit(r.itemId))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <CardReceiptCheck
        txs={bankTxs}
        purchases={purchases}
        exempt={exempt}
        onExempt={async (next) => {
          await getStore().saveSetting(RECEIPT_EXEMPT_KEY, next);
          setExempt(next);
        }}
        onAddReceipt={(t) => startNew({ date: t.date, vendor: cardPayee(t.payee), lines: [{ ...emptyLine(), unitPrice: t.out, amount: t.out }] })}
      />

      {pasting && (
        <PasteDialog
          month={month}
          items={items}
          learned={learned}
          onCancel={() => setPasting(false)}
          onUse={(p, balance) => {
            setPasting(false);
            if (balance) void saveBalance(balance);
            startNew(p);
          }}
        />
      )}
      {sheet && <SheetDialog {...sheet} items={items} learned={learned} onCancel={() => setSheet(null)} onSave={(picked, link) => void saveSheet(picked, link)} />}
      {liquor && <LiquorDialog {...liquor} items={items} onCancel={() => setLiquor(null)} onSave={(vendor, createItems) => void saveLiquor(liquor.ledger, vendor, createItems)} />}
      {viewing && <PurchaseViewer purchase={viewing} items={items} onClose={() => setViewing(null)} />}
      {editing && <PurchaseEditor purchase={editing} items={items} onChange={setEditing} onSave={() => save(editing)} onCancel={() => void cancelEdit()} />}
      {confirmDelete && (
        <ConfirmDialog title="영수증을 지울까요?" confirmLabel="지우기" cancelLabel="취소" danger onConfirm={() => remove(confirmDelete)} onCancel={() => setConfirmDelete(null)}>
          <p>
            {confirmDelete.date} {confirmDelete.vendor} {won(purchaseTotal(confirmDelete))}. 이미 바뀐 기준단가는 그대로 남아요.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

function PurchaseEditor({ purchase, items, onChange, onSave, onCancel }: { purchase: Purchase; items: Item[]; onChange: (p: Purchase) => void; onSave: () => void; onCancel: () => void }) {
  const p = purchase;
  const [missingName, setMissingName] = useState(false);
  const [askPhoto, setAskPhoto] = useState(false);
  const setLine = (i: number, patch: Partial<PurchaseLine>) => {
    if ("name" in patch && patch.name?.trim()) setMissingName(false);
    const lines = p.lines.map((l, j) => {
      if (j !== i) return l;
      const next = { ...l, ...patch };
      if ("unitPrice" in patch || "qty" in patch) next.amount = Math.round(next.unitPrice * next.qty);
      if ("itemId" in patch && next.itemId) {
        const unit = items.find((x) => x.id === next.itemId)?.baseUnit ?? "ea";
        next.itemQty = guessItemQty(next.name, next.qty, unit) ?? 0;
      }
      if ("itemId" in patch && !next.itemId) next.itemQty = 0;
      return next;
    });
    onChange({ ...p, lines });
  };
  const activeItems = items.filter((i) => i.active);
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="매입 영수증">
      <div className="card max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">매입 영수증</h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onCancel}>
            닫기
          </button>
        </div>
        <div className="grid grid-cols-[8.5rem_1fr] gap-2">
          <input aria-label="매입 날짜" type="date" className="field" value={p.date} onChange={(e) => onChange({ ...p, date: e.target.value })} />
          <input aria-label="거래처" className="field" placeholder="거래처 (예: 홈마트)" value={p.vendor} onChange={(e) => onChange({ ...p, vendor: e.target.value })} />
        </div>

        <div className="space-y-2">
          <div className="hidden grid-cols-[1fr_5rem_3.5rem_6rem_2rem] gap-1 px-1 text-[11px] text-stone-400 sm:grid">
            <span>상품명</span>
            <span className="text-right">단가</span>
            <span className="text-right">수량</span>
            <span className="text-right">금액</span>
            <span />
          </div>
          {p.lines.map((l, i) => (
            <div key={i} className="space-y-1 rounded-xl bg-stone-50 p-2">
              <div className="grid grid-cols-[1fr_5rem_3.5rem_6rem_2rem] items-center gap-1">
                <input aria-label={`상품명 ${i + 1}`} className="field px-2" placeholder="상품명 (예: 특란 30구)" value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} />
                <MoneyInput label={`단가 ${i + 1}`} value={l.unitPrice} onChange={(n) => setLine(i, { unitPrice: n ?? 0 })} placeholder="단가" />
                <input aria-label={`수량 ${i + 1}`} inputMode="decimal" className="field num px-1 text-right" value={l.qty || ""} onChange={(e) => setLine(i, { qty: Number(e.target.value.replace(/[^\d.]/g, "")) || 0 })} placeholder="수량" />
                <MoneyInput label={`금액 ${i + 1}`} value={l.amount} onChange={(n) => setLine(i, { amount: n ?? 0 })} placeholder="금액" />
                <button className="btn-ghost px-1 py-1 text-xs" aria-label={`줄 ${i + 1} 지우기`} onClick={() => onChange({ ...p, lines: p.lines.filter((_, j) => j !== i) })}>
                  ✕
                </button>
              </div>
              <div className="grid grid-cols-[6.5rem_1fr_7rem_3.2rem] items-center gap-1 text-xs">
                <select aria-label={`분류 ${i + 1}`} className="field px-2 py-1.5 text-xs" value={l.category} onChange={(e) => setLine(i, { category: e.target.value as PurchaseCategory })}>
                  {PURCHASE_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <select aria-label={`품목 연결 ${i + 1}`} className="field px-2 py-1.5 text-xs" value={l.itemId ?? ""} onChange={(e) => setLine(i, { itemId: e.target.value || null })}>
                  <option value="">원가율 품목에 연결 안 함</option>
                  {activeItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} ({unitLabel(it.baseUnit)})
                    </option>
                  ))}
                </select>
                {l.itemId ? (
                  <div className="flex items-center gap-1">
                    <input aria-label={`품목 수량 ${i + 1}`} inputMode="decimal" className="field num px-1 py-1.5 text-right text-xs" value={l.itemQty || ""} onChange={(e) => setLine(i, { itemQty: Number(e.target.value.replace(/[^\d.]/g, "")) || 0 })} placeholder="수량" />
                    <span className="whitespace-nowrap text-xs text-stone-500">{unitLabel(itemUnitOf(items, l.itemId))}</span>
                  </div>
                ) : (
                  <span />
                )}
                <label className="flex items-center justify-end gap-1 text-xs text-stone-600" title="닭고기·채소·계란처럼 부가세가 없는 품목">
                  <input type="checkbox" aria-label={`면세 ${i + 1}`} checked={!!l.taxFree} onChange={(e) => setLine(i, { taxFree: e.target.checked || undefined })} />
                  면세
                </label>
              </div>
              {l.itemId && l.itemQty > 0 && (
                <p className="num text-right text-xs text-stone-500">
                  → {num(lineUnitCost(p, l) ?? 0)}원/{unitLabel(itemUnitOf(items, l.itemId))} (할인 반영 · 부가세 뺀 공급가)
                </p>
              )}
            </div>
          ))}
          <button className="btn-ghost w-full py-1.5 text-xs" onClick={() => onChange({ ...p, lines: [...p.lines, emptyLine()] })}>
            + 줄 추가
          </button>
        </div>

        <div className="grid grid-cols-2 items-end gap-2">
          <label className="space-y-1 text-xs text-stone-500">
            할인 합계 (영수증의 할인금액)
            <MoneyInput label="할인 합계" value={p.discount} onChange={(n) => onChange({ ...p, discount: n ?? 0 })} />
          </label>
          <p className="num text-right text-sm">
            합계 <b>{won(purchaseTotal(p))}</b>
          </p>
        </div>

        {/* 부가세 — 원가율은 공급가로, 미지급금은 부가세 포함으로 센다 */}
        <div className="space-y-2 rounded-xl bg-stone-50 p-2">
          <div className="grid grid-cols-2 items-end gap-2">
            <label className="space-y-1 text-xs text-stone-500">
              부가세 (영수증에 찍힌 금액, 면세만 샀으면 0)
              <MoneyInput label="부가세" allowEmpty placeholder="모름" value={p.vat ?? null} onChange={(n) => onChange({ ...p, vat: n ?? undefined })} />
            </label>
            <label className="space-y-1 text-xs text-stone-500">
              보증금 순액 (주류 병·상자, 낸 것 − 돌려받은 것)
              <MoneyInput label="보증금 순액" allowEmpty placeholder="없음" value={p.deposit ?? null} onChange={(n) => onChange({ ...p, deposit: n ?? undefined })} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs text-stone-600">
            <input type="checkbox" aria-label="줄 금액이 공급가" checked={!!p.vatExcluded} onChange={(e) => onChange({ ...p, vatExcluded: e.target.checked || undefined })} />
            줄 금액이 공급가예요 (본사 거래명세표·세금계산서처럼 부가세가 따로 적힌 경우)
          </label>
          <p className="num text-right text-xs text-stone-600">
            {p.vat === undefined ? (
              <span className="text-amber-700">부가세를 모르면 원가율은 금액 그대로(부가세 포함)로 계산돼요.</span>
            ) : (
              <>
                공급가 {won(purchaseSupply(p))} + 부가세 {won(p.vat)} = <b>{won(purchaseTotal(p))}</b>
              </>
            )}
            {p.deposit ? <span className="ml-2 text-stone-500">· 미지급금엔 보증금 {won(p.deposit)}까지 {won(purchaseTotal(p) + p.deposit)}</span> : null}
          </p>
        </div>

        <PhotoStrip ownerId={p.id} />
        <label className="flex items-center gap-2 text-xs text-stone-600">
          <input type="checkbox" aria-label="종이 영수증 없음" checked={!!p.noPhoto} onChange={(e) => onChange({ ...p, noPhoto: e.target.checked || undefined })} />
          종이 영수증이 없어요 (온라인 주문 등) — 사진 없이 둬도 「사진 없는 영수증」에 안 떠요
        </label>
        {askPhoto && !p.noPhoto && (
          <Notice tone="warn">
            <b>📷 사진이 아직 없어요.</b> 위 「+ 사진·PDF 붙이기」로 영수증 사진을 붙인 뒤 저장해 주세요. 사진이 없으면 「사진 없이 저장」을 한 번 더 누르세요 — 목록 위 「사진 없는 영수증」에 남아요.
          </Notice>
        )}

        {/* 저장이 막히는 까닭은 창 안에서 보여 준다 (창 뒤에 뜨면 안 보인다) */}
        {missingName && <Notice tone="warn">상품명을 한 줄 이상 적어 주세요. 상품명과 금액이 있는 줄만 저장돼요.</Notice>}
        <div className="flex gap-2">
          <button className="btn-ghost flex-1" onClick={onCancel}>
            취소
          </button>
          <button
            className="btn-primary flex-1"
            onClick={async () => {
              if (!p.lines.some((l) => l.name.trim() && l.amount > 0)) return setMissingName(true);
              // 사진 없이 저장하려 하면 한 번 묻는다 — 텍스트로 붙여넣기는 글자만 받아서 사진이 빠지기 쉽다
              if (!askPhoto && !p.noPhoto && photosAvailable() && (await listPhotos(p.id)).filter((x) => x.size > 0).length === 0) return setAskPhoto(true);
              onSave();
            }}
          >
            {askPhoto ? "사진 없이 저장" : "저장"}
          </button>
        </div>
      </div>
    </div>
  );
}

// 10.4kg·0.2kg처럼 소수점이 있으면 한 자리까지
const fmtQty = (q: number) => (Number.isInteger(q) ? num(q) : q.toFixed(1));

function itemUnitOf(items: Item[], id: string) {
  return items.find((i) => i.id === id)?.baseUnit ?? "ea";
}

// 텍스트로 붙여넣기 — 폰 클로드·챗GPT 앱에 영수증 사진을 올려 받은 글자를 그대로 붙이면 줄로 바꿔 준다.
function PasteDialog({ month, items, learned, onUse, onCancel }: { month: string; items: Item[]; learned: LearnedLinks; onUse: (p: Partial<Purchase>, balance?: LiquorBalance | null) => void; onCancel: () => void }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  // 주류 판매계산서는 보증금·채권잔액이 섞여 있어 읽는 법이 다르다. 글자를 보고 알아서 고른다.
  const looksLiquor = /보증금|채권잔액|술값소계|주류/.test(text);
  const liquor = useMemo(() => {
    if (!looksLiquor || !text.trim()) return null;
    try {
      return { ok: parseLiquorText(text, month), error: null as string | null };
    } catch (e) {
      return { ok: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [looksLiquor, text, month]);
  const parsed = useMemo(() => (!looksLiquor && text.trim() ? parseReceiptText(text, month) : null), [looksLiquor, text, month]);

  const useLiquor = () => {
    const r = liquor?.ok;
    if (!r) return;
    const p = liquorDayToPurchase(r.day, r.vendor || "주류", items);
    onUse({ date: r.day.date || undefined, vendor: p.vendor, lines: p.lines, discount: p.discount, vat: p.vat, ...(p.deposit !== undefined ? { deposit: p.deposit } : {}), memo: (p.memo ?? "").replace("주류 원장에서 읽음", "주류 영수증에서 읽음") }, r.balance !== null && r.day.date ? { date: r.day.date, amount: r.balance } : null);
  };

  const build = () => {
    if (!parsed) return;
    const lines: PurchaseLine[] = parsed.lines.map((l) => {
      const line = toPurchaseLine(l);
      const it = matchItem(l.name, items, learned);
      if (it) {
        line.itemId = it.id;
        line.itemQty = guessItemQty(l.name, l.qty, it.baseUnit) ?? 0;
      }
      return line;
    });
    onUse({ date: parsed.date || undefined, vendor: parsed.vendor || "", lines, discount: parsed.discount, ...(parsed.vat !== null ? { vat: parsed.vat } : {}) });
  };

  const linked = parsed ? parsed.lines.filter((l) => matchItem(l.name, items, learned)).length : 0;
  const sum = parsed ? parsed.lines.reduce((a, l) => a + l.amount, 0) - parsed.discount : 0;

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="텍스트로 영수증 붙여넣기">
      <div className="card max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">텍스트로 붙여넣기</h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onCancel}>
            닫기
          </button>
        </div>

        <details className="rounded-xl bg-stone-50 p-2 text-xs text-stone-600">
          <summary className="cursor-pointer font-semibold text-stone-700">폰에서 하는 법 (누르면 펼쳐져요)</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-4">
            <li>폰 클로드(또는 챗GPT) 앱을 열고 영수증 사진을 올려요.</li>
            <li>아래 지시문을 같이 붙여 넣어요. (한 번 복사해 두면 계속 써요)</li>
            <li>나온 글자를 복사해서 아래 칸에 붙여 넣어요.</li>
          </ol>
          <p className="mt-2 text-xs text-stone-500">주류 판매계산서는 보증금·채권잔액이 있어서 지시문이 달라요. 아래 글은 지금 칸에 붙인 내용에 맞춰 바뀝니다.</p>
          <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-white p-2 text-xs text-stone-700">{looksLiquor ? LIQUOR_PROMPT : RECEIPT_PROMPT}</pre>
          <button
            className="btn-ghost mt-1 px-2 py-1 text-xs"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(looksLiquor ? LIQUOR_PROMPT : RECEIPT_PROMPT);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? "복사했어요" : "지시문 복사"}
          </button>
        </details>

        <textarea
          aria-label="영수증 텍스트"
          className="field h-40 w-full font-mono text-xs"
          placeholder={"거래처: 홈마트\n날짜: 2026-09-20\n특란 30구 | 5,800 | 2 | 11,600\n대파 1단 | 2,500 | 3 | 7,500\n할인: 600\n합계: 18,500"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />

        {parsed && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-stone-500">이렇게 읽었어요</p>
            <div className="num grid grid-cols-3 gap-2 rounded-xl bg-stone-50 p-2 text-xs">
              <div>
                <p className="text-xs text-stone-500">거래처</p>
                <p className="font-bold">{parsed.vendor || "못 읽음"}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">날짜</p>
                <p className="font-bold">{parsed.date || "못 읽음"}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">합계</p>
                <p className="font-bold">{won(sum)}</p>
              </div>
            </div>
            {parsed.notes.map((n, i) => (
              <Notice key={i} tone="warn">
                {n}
              </Notice>
            ))}
            {parsed.lines.length > 0 && (
              <>
                <ul className="divide-y divide-stone-100 text-xs">
                  {parsed.lines.map((l, i) => {
                    const it = matchItem(l.name, items, learned);
                    return (
                      <li key={i} className="flex items-center justify-between gap-2 py-1">
                        <span className="min-w-0 flex-1 truncate">
                          {l.name}
                          {it && <span className="ml-1 rounded bg-orange-50 px-1 py-0.5 text-[11px] text-orange-700">→ {it.name}</span>}
                        </span>
                        <span className="num whitespace-nowrap text-stone-500">
                          {num(l.unitPrice)} × {fmtQty(l.qty)} ={" "}
                        </span>
                        <span className="num whitespace-nowrap font-semibold">{won(l.amount)}</span>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-xs text-stone-500">
                  {parsed.lines.length}줄 · 품목 자동 연결 {linked}개{parsed.discount > 0 ? ` · 할인 ${won(parsed.discount)}` : ""}. 넣은 뒤에도 고칠 수 있어요.
                </p>
              </>
            )}
          </div>
        )}

        {liquor?.error && <Notice tone="error">{liquor.error}</Notice>}
        {liquor?.ok && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-stone-500">주류 영수증으로 읽었어요</p>
            <div className="num grid grid-cols-2 gap-2 rounded-xl bg-stone-50 p-2 text-xs sm:grid-cols-4">
              <div>
                <p className="text-xs text-stone-500">거래처</p>
                <p className="font-bold">{liquor.ok.vendor || "못 읽음"}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">날짜</p>
                <p className="font-bold">{liquor.ok.day.date || "못 읽음"}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">술값 (매입)</p>
                <p className="font-bold">{won(liquor.ok.day.subtotal)}</p>
              </div>
              <div>
                <p className="text-xs text-stone-500">채권잔액</p>
                <p className="font-bold">{liquor.ok.balance === null ? "못 읽음" : won(liquor.ok.balance)}</p>
              </div>
            </div>
            {liquor.ok.notes.map((n, i) => (
              <Notice key={i} tone="warn">
                {n}
              </Notice>
            ))}
            <ul className="divide-y divide-stone-100 text-xs">
              {liquor.ok.day.lines.map((l, i) => {
                const it = matchItem(l.displayName, items);
                return (
                  <li key={i} className="flex items-center justify-between gap-2 py-1">
                    <span className="min-w-0 flex-1 truncate">
                      {l.displayName}
                      {l.specMl ? ` ${l.specMl}ml` : ""} × {l.box}박스
                      {it && l.bottles && <span className="ml-1 rounded bg-orange-50 px-1 py-0.5 text-[11px] text-orange-700">→ {it.name} {l.bottles}병</span>}
                    </span>
                    <span className="num whitespace-nowrap text-stone-500">{l.perBottle ? `${num(l.perBottle)}원/병` : ""}</span>
                    <span className="num whitespace-nowrap font-semibold">{won(l.subtotal)}</span>
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-stone-500">
              보증금 {won(liquor.ok.day.deposit)}은 원가에서 뺐어요 (빈 병 돌려주면 받는 돈){liquor.ok.day.returned ? ` · 이번에 돌려받은 빈병값 ${won(liquor.ok.day.returned)}` : ""}.
            </p>
          </div>
        )}

        <div className="flex gap-2">
          <button className="btn-ghost flex-1" onClick={onCancel}>
            취소
          </button>
          {liquor ? (
            <button className="btn-primary flex-1" disabled={!liquor.ok} onClick={useLiquor}>
              이대로 넣기
            </button>
          ) : (
            <button className="btn-primary flex-1" disabled={!parsed || parsed.lines.length === 0} onClick={build}>
              이대로 넣기
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// 영수증 사진 — 이 브라우저 안에만 저장한다 (다른 기기·시연 모드에서는 안 보임)
// 사진 보기 — 실물 명세표와 입력한 숫자를 나란히 놓고 대조한다
function PurchaseViewer({ purchase, items, onClose }: { purchase: Purchase; items: Item[]; onClose: () => void }) {
  const p = purchase;
  const [photos, setPhotos] = useState<PhotoMeta[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void (async () => {
      const list = await listPhotos(p.id);
      const next: Record<string, string> = {};
      for (const ph of list) {
        const blob = await getPhotoBlob(ph.id);
        if (blob) {
          next[ph.id] = URL.createObjectURL(blob);
          made.push(next[ph.id]);
        }
      }
      if (!alive) {
        made.forEach((u) => URL.revokeObjectURL(u));
        return;
      }
      setPhotos(list);
      setUrls(next);
      setCurrent(list[0]?.id ?? null);
    })();
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [p.id]);

  const itemName = (id: string) => items.find((i) => i.id === id)?.name ?? id;
  const currentUrl = current ? urls[current] : undefined;

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="영수증 사진과 입력한 숫자">
      <div className="card max-h-[92vh] w-full max-w-4xl space-y-3 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">
            {p.date.slice(5).replace("-", "/")} {p.vendor} <span className="num text-xs font-normal text-stone-500">{won(purchaseTotal(p))}</span>
          </h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onClose}>
            닫기
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            {currentUrl && photos.find((ph) => ph.id === current)?.type === "application/pdf" ? (
              <iframe src={currentUrl} title="명세표 PDF" className="h-[60vh] w-full rounded-xl bg-white ring-1 ring-stone-200" />
            ) : currentUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={currentUrl} alt="영수증 사진" className="max-h-[60vh] w-full cursor-zoom-in rounded-xl object-contain" onClick={() => window.open(currentUrl, "_blank")} />
            ) : (
              <p className="text-xs text-stone-500">붙여 둔 사진·PDF가 없어요.</p>
            )}
            {photos.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {photos.map((ph) =>
                  ph.type === "application/pdf" ? (
                    <button key={ph.id} className={`h-14 w-14 rounded-lg bg-white text-lg ring-1 ring-stone-200 ${current === ph.id ? "ring-2 ring-orange-500" : ""}`} title={ph.name} onClick={() => setCurrent(ph.id)}>
                      📄
                    </button>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={ph.id} src={urls[ph.id]} alt={ph.name} className={`h-14 w-14 cursor-pointer rounded-lg object-cover ${current === ph.id ? "ring-2 ring-orange-500" : ""}`} onClick={() => setCurrent(ph.id)} />
                  ),
                )}
              </div>
            )}
            <p className="text-xs text-stone-500">사진을 누르면 새 창에서 크게 봐요. 사진은 이 컴퓨터 브라우저에만 있어요.</p>
          </div>
          <div>
            <ul className="divide-y divide-stone-100 text-xs">
              {p.lines.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-2 py-1">
                  <span className="min-w-0 flex-1">
                    {l.name}
                    {l.itemId && <span className="ml-1 rounded bg-orange-50 px-1 py-0.5 text-[11px] text-orange-700">{itemName(l.itemId)}</span>}
                  </span>
                  <span className="num whitespace-nowrap text-stone-500">
                    {num(l.unitPrice)} × {fmtQty(l.qty)}
                  </span>
                  <span className="num w-20 whitespace-nowrap text-right font-semibold">{won(l.amount)}</span>
                </li>
              ))}
            </ul>
            {p.discount > 0 && (
              <p className="num mt-1 flex justify-between text-xs text-stone-500">
                <span>할인</span>
                <span>-{won(p.discount)}</span>
              </p>
            )}
            <p className="num mt-1 flex justify-between border-t border-stone-200 pt-1 text-sm font-bold">
              <span>합계</span>
              <span>{won(purchaseTotal(p))}</span>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// 주류 원장 미리보기 — 입고일별 술값·보증금·검산, 술별 병당 원가와 품목 연결을 보여 주고 넣는다
function LiquorDialog({ ledger, fileName, vendor: initialVendor, items, onSave, onCancel }: { ledger: LiquorLedger; fileName: string; vendor: string; items: Item[]; onSave: (vendor: string, createItems: boolean) => void; onCancel: () => void }) {
  const [vendor, setVendor] = useState(initialVendor);
  const [createItems, setCreateItems] = useState(true);
  const brands = liquorBrands(ledger);
  const willCreate = newLiquorItems(ledger, items);
  const days = ledger.days.filter((d) => d.lines.length > 0);
  const netDeposit = ledger.totals.deposit - ledger.totals.returned;

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="주류 원장 미리보기">
      <div className="card max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">
            주류 원장 <span className="text-xs font-normal text-stone-500">{fileName}</span>
          </h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onCancel}>
            닫기
          </button>
        </div>

        <label className="block space-y-1 text-xs text-stone-500">
          거래처 이름 (한 번 적으면 다음에도 그대로)
          <input aria-label="주류 거래처" className="field" value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="예: ○○주류" />
        </label>

        {ledger.notes.map((n, i) => (
          <Notice key={i} tone="warn">
            {n}
          </Notice>
        ))}
        {ledger.notes.length === 0 && <Notice tone="ok">입고일마다 일계 줄과 맞춰 봤어요. 빠진 줄 없이 다 맞아요.</Notice>}

        <div>
          <p className="mb-1 text-xs font-semibold text-stone-500">입고일별</p>
          <div className="num overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[11px] text-stone-400">
                <tr>
                  <th className="py-1 text-left font-normal">날짜</th>
                  <th className="text-right font-normal">박스</th>
                  <th className="text-right font-normal">술값</th>
                  <th className="text-right font-normal">보증금</th>
                  <th className="text-right font-normal">빈병 반납</th>
                  <th className="text-right font-normal">검산</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {days.map((d) => (
                  <tr key={d.date}>
                    <td className="py-1">{d.date.slice(5).replace("-", "/")}</td>
                    <td className="text-right">{num(d.lines.reduce((a, l) => a + l.box, 0))}</td>
                    <td className="text-right font-semibold">{won(d.subtotal)}</td>
                    <td className="text-right text-stone-500">{won(d.deposit)}</td>
                    <td className="text-right text-stone-500">{d.returned ? `-${won(d.returned)}` : "-"}</td>
                    <td className="text-right">{d.mismatch ? "⚠" : d.checked ? "✓" : "-"}</td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="py-1">합계</td>
                  <td className="text-right">{num(ledger.totals.box)}</td>
                  <td className="text-right">{won(ledger.totals.subtotal)}</td>
                  <td className="text-right text-stone-500">{won(ledger.totals.deposit)}</td>
                  <td className="text-right text-stone-500">-{won(ledger.totals.returned)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-xs text-stone-500">
            매입 영수증에는 <b>술값만</b> 들어가요. 보증금은 빈병을 돌려주면 돌아오는 돈이라 원가가 아니에요 (이 파일 기간 동안 아직 안 돌아온 보증금 {won(netDeposit)}).
            {ledger.balance !== null && (
              <>
                {" "}
                파일 끝 외상 잔액은 <b>{won(ledger.balance)}</b> — 말일 결제 때 통장에서 나가는 돈과 맞춰 보세요.
              </>
            )}
          </p>
        </div>

        <div>
          <p className="mb-1 text-xs font-semibold text-stone-500">술별 병당 원가 (부가세 포함)</p>
          <ul className="num divide-y divide-stone-100 text-xs">
            {brands.map((b) => {
              const linked = matchItem(b.displayName, items);
              const creating = !linked && willCreate.some((i) => i.name === b.displayName);
              return (
                <li key={`${b.displayName}${b.specMl}`} className="flex items-center justify-between gap-2 py-1">
                  <span className="min-w-0 flex-1">
                    {b.displayName} <span className="text-stone-400">{b.specMl}ml</span>
                    {linked ? (
                      <span className="ml-1 rounded bg-orange-50 px-1 py-0.5 text-[11px] text-orange-700">→ {linked.name}</span>
                    ) : creating && createItems ? (
                      <span className="ml-1 rounded bg-emerald-50 px-1 py-0.5 text-[11px] text-emerald-700">새 품목</span>
                    ) : (
                      <span className="ml-1 rounded bg-stone-100 px-1 py-0.5 text-[11px] text-stone-500">연결 안 함</span>
                    )}
                  </span>
                  <span className="whitespace-nowrap text-stone-500">
                    {num(b.box)}박스{b.bottles !== null ? ` · ${num(b.bottles)}병` : ""}
                  </span>
                  <span className="w-20 whitespace-nowrap text-right font-semibold">{b.perBottle !== null ? `${num(Math.round(b.perBottle))}원/병` : "병 수 모름"}</span>
                </li>
              );
            })}
          </ul>
          {willCreate.length > 0 && (
            <label className="mt-2 flex items-start gap-2 text-xs text-stone-600">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-orange-600" checked={createItems} onChange={(e) => setCreateItems(e.target.checked)} />
              <span>
                원가율 품목에 없는 술 {willCreate.length}개를 <b>병 단위 품목</b>으로 새로 만들어요 ({willCreate.map((i) => i.name).join(", ")}). 이미 다른 이름으로 있는 술이면 끄고 나중에 영수증에서 직접 연결하세요.
              </span>
            </label>
          )}
        </div>

        <div className="flex gap-2">
          <button className="btn-ghost flex-1" onClick={onCancel}>
            취소
          </button>
          <button className="btn-primary flex-1" disabled={days.length === 0} onClick={() => onSave(vendor, createItems)}>
            {days.length}건 넣기
          </button>
        </div>
        <p className="text-xs text-stone-500">같은 파일을 다시 올려도 겹치지 않고 그 입고일 영수증이 새 내용으로 바뀌어요.</p>
      </div>
    </div>
  );
}

// 영수증 정리 엑셀 미리보기 — 영수증마다 넣을지 고르고, 식비·개인 물품뿐인 영수증은 기본으로 빼 둔다
function SheetDialog({ receipts, notes, fileName, items, learned, onSave, onCancel }: { receipts: SheetReceipt[]; notes: string[]; fileName: string; items: Item[]; learned: LearnedLinks; onSave: (picked: SheetReceipt[], link: boolean) => void; onCancel: () => void }) {
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(receipts.map((r) => [r.key, !r.personal])));
  const [link, setLink] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const picked = receipts.filter((r) => on[r.key]);
  const total = picked.reduce((a, r) => a + receiptTotal(r), 0);
  const skipped = receipts.filter((r) => !on[r.key]);
  // 영수증에 할인이 적혀 있는데 결제액이 품목 합계와 같으면: 할인은 이미 품목 가격에 들어간 것으로 본다
  const shownOnly = receipts.filter((r) => r.shownDiscount > 0 && receiptDiscount(r) === 0);

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="영수증 엑셀 미리보기">
      <div className="card max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">
            영수증 엑셀 <span className="text-xs font-normal text-stone-500">{fileName}</span>
          </h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onCancel}>
            닫기
          </button>
        </div>

        {notes.map((n, i) => (
          <Notice key={i} tone="warn">
            {n}
          </Notice>
        ))}
        {shownOnly.length > 0 && (
          <Notice tone="info">
            할인이 적혀 있지만 결제액이 품목 합계와 같은 영수증이 {shownOnly.length}건 있어요 ({shownOnly.map((r) => `${r.date.slice(5).replace("-", "/")} ${r.vendor}`).join(", ")}). 할인은 이미 품목 가격에 들어간 것으로 보고 <b>결제액 그대로</b> 넣어요. 카드 내역과 다르면 알려 주세요.
          </Notice>
        )}

        <ul className="divide-y divide-stone-100 text-xs">
          {receipts.map((r) => {
            const kinds = [...new Set(r.lines.map((l) => l.rawCategory).filter(Boolean))];
            return (
              <li key={r.key} className={`py-1.5 ${on[r.key] ? "" : "opacity-50"}`}>
                <div className="flex items-center gap-2">
                  <input type="checkbox" aria-label={`${r.date} ${r.vendor} 넣기`} className="h-4 w-4 accent-orange-600" checked={!!on[r.key]} onChange={(e) => setOn({ ...on, [r.key]: e.target.checked })} />
                  <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(open === r.key ? null : r.key)}>
                    <span className="num font-semibold">
                      {r.date.slice(5).replace("-", "/")} {r.time}
                    </span>{" "}
                    <span className="font-semibold">{r.vendor}</span> <span className="text-stone-400">{r.lines.length}줄 ▾</span>
                    <span className="block truncate text-xs text-stone-500">
                      {kinds.join(" · ")}
                      {r.personal ? " — 식비·개인 물품이라 뺐어요" : ""}
                    </span>
                  </button>
                  <span className="num whitespace-nowrap text-right font-semibold">
                    {won(receiptTotal(r))}
                    {receiptDiscount(r) > 0 && <span className="block text-[11px] font-normal text-stone-500">할인 -{won(receiptDiscount(r))}</span>}
                  </span>
                </div>
                {open === r.key && (
                  <ul className="mt-1 space-y-0.5 rounded-lg bg-stone-50 p-2 text-xs">
                    {r.lines.map((l, i) => {
                      const it = link && linkableCategory(toPurchaseCategory(l.rawCategory)) ? matchItem(l.name, items, learned) : null;
                      return (
                        <li key={i} className="flex justify-between gap-2">
                          <span className="min-w-0 flex-1">
                            {l.name} <span className="text-stone-400">{l.rawCategory}</span>
                            {it && <span className="ml-1 rounded bg-orange-50 px-1 text-[11px] text-orange-700">→ {it.name}</span>}
                          </span>
                          <span className="num whitespace-nowrap text-stone-500">
                            {num(l.unitPrice)} × {fmtQty(l.qty)} = {won(l.amount)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        <div className="num flex justify-between rounded-xl bg-stone-50 p-2 text-sm">
          <span>
            넣을 영수증 <b>{picked.length}건</b>
            {skipped.length > 0 && <span className="text-xs text-stone-500"> · 뺀 것 {skipped.length}건 {won(skipped.reduce((a, r) => a + receiptTotal(r), 0))}</span>}
          </span>
          <b>{won(total)}</b>
        </div>

        <label className="flex items-start gap-2 text-xs text-stone-600">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-orange-600" checked={link} onChange={(e) => setLink(e.target.checked)} />
          <span>상품명에 원가율 품목 이름이 들어 있으면 자동으로 연결해요 (줄을 눌러 “→ 품목”을 확인하세요). 연결되고 수량이 잡히면 그 품목의 기준단가가 이 매입가로 바뀌어요.</span>
        </label>
        <p className="text-xs text-stone-500">매입 영수증은 품목별 매입가를 보는 곳이라 손익에 따로 더하지 않아요. 손익은 통장의 체크카드 출금으로 잡혀요. 같은 파일을 다시 올려도 겹치지 않아요.</p>

        <div className="flex gap-2">
          <button className="btn-ghost flex-1" onClick={onCancel}>
            취소
          </button>
          <button className="btn-primary flex-1" disabled={picked.length === 0} onClick={() => onSave(picked, link)}>
            {picked.length}건 넣기
          </button>
        </div>
      </div>
    </div>
  );
}

// 영수증 없는 체크카드 결제 — 체크카드 출금마다 매입 영수증이 있는지 맞춰 보고, 없는 것만 모아 보여 준다
function CardReceiptCheck({
  txs,
  purchases,
  exempt,
  onExempt,
  onAddReceipt,
}: {
  txs: Transaction[];
  purchases: Purchase[];
  exempt: ReceiptExempt;
  onExempt: (next: ReceiptExempt) => Promise<void>;
  onAddReceipt: (t: Transaction) => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const [showExempt, setShowExempt] = useState(false);
  const r = useMemo(() => matchCardReceipts(txs, purchases, exempt), [txs, purchases, exempt]);
  // "필요 없음"을 되돌린다 — 이 결제만 뺀 것이면 그 결제만, "늘 필요 없는 거래처"면 그 거래처 표시를 푼다
  const undoExempt = (e: (typeof r.exempt)[number]) =>
    void onExempt({
      txIds: exempt.txIds.filter((id) => id !== e.tx.id),
      payees: e.reason.startsWith("늘") ? exempt.payees.filter((p) => p !== cardPayee(e.tx.payee)) : exempt.payees,
    });
  if (r.cardCount === 0)
    return (
      <section className="card space-y-1">
        <h2 className="text-base font-bold">영수증 없는 체크카드 결제</h2>
        <p className="text-xs text-stone-500">
          이 달 통장에 체크카드 결제가 없어요. 올리기 탭에 은행 거래내역을 올리면 체크카드 결제(농협은 “NH체크 ○○”)를 매입 영수증과 맞춰 보고, 영수증이 없는 결제만 여기에 모아 보여 줘요.
        </p>
      </section>
    );
  const missingSum = r.missing.reduce((a, t) => a + t.out, 0);
  const md = (d: string) => d.slice(5).replace("-", "/");

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold">
          영수증 없는 체크카드 결제 <span className="text-xs font-normal text-stone-500">통장 체크카드 출금 ↔ 매입 영수증</span>
        </h2>
        <span className="num text-xs text-stone-500">
          체크카드 {r.cardCount}건 · 영수증과 맞음 {r.matched.length} · 필요 없음 {r.exempt.length} · 취소 {r.cancelled.length}
        </span>
      </div>
      <p className="text-xs text-stone-600">
        통장의 체크카드 결제를 금액이 같은 매입 영수증(날짜 ±3일, 한 번에 여러 곳을 결제했으면 영수증 2~3장의 합)과 맞춰 봐요. 같은 날 카드 취소는 원래 결제와 함께 빠지고, “손익에 안 넣음”(개인)·통신비 같은 청구서도 빠져요.
      </p>

      {r.missing.length === 0 ? (
        <Notice tone="ok">이 달 체크카드 결제는 모두 영수증과 맞아요.</Notice>
      ) : (
        <>
          <Notice tone="warn">
            영수증이 없는 결제 <b>{r.missing.length}건</b> · {won(missingSum)}
          </Notice>
          <ul className="divide-y divide-stone-100 text-sm">
            {r.missing.map((t) => (
              // 금액은 늘 같은 자리(오른쪽), 버튼은 늘 아랫줄 — 줄마다 위치가 달라 보이지 않게
              <li key={t.id} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1 py-2">
                <div className="min-w-0">
                  <p className="font-semibold">
                    <span className="num">{md(t.date)}</span> {cardPayee(t.payee)}
                  </p>
                  <p className="text-xs text-stone-500">
                    지금 분류: {t.major ?? "미분류"}
                    {t.minor ? ` / ${t.minor}` : ""}
                  </p>
                </div>
                <span className="num whitespace-nowrap text-right text-base font-bold">{won(t.out)}</span>
                <div className="col-span-2 flex flex-wrap gap-1.5">
                  <button className="btn-primary whitespace-nowrap px-2 py-1 text-xs" onClick={() => onAddReceipt(t)}>
                    영수증 넣기
                  </button>
                  <button className="btn-ghost whitespace-nowrap px-2 py-1 text-xs" onClick={() => void onExempt({ ...exempt, txIds: [...exempt.txIds, t.id] })}>
                    이 결제는 필요 없음
                  </button>
                  <button className="btn-ghost whitespace-nowrap px-2 py-1 text-xs" onClick={() => void onExempt({ ...exempt, payees: [...exempt.payees, cardPayee(t.payee)] })}>
                    이 거래처는 늘 필요 없음
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="text-xs text-stone-500">개인 결제면 올리기 탭에서 그 줄을 “제외 · 손익에 안 넣음”으로 바꾸면 여기서도 빠져요. 교통·주차·식대처럼 영수증까지는 필요 없는 건 “필요 없음”을 누르세요.</p>
        </>
      )}

      {r.exempt.length > 0 && (
        <div className="rounded-xl bg-stone-50 p-2">
          <button className="flex w-full items-center justify-between text-left text-xs" onClick={() => setShowExempt((v) => !v)} aria-expanded={showExempt}>
            <span>
              <b>필요 없음으로 둔 결제 {r.exempt.length}건</b> · {won(r.exempt.reduce((a, e) => a + e.tx.out, 0))}
            </span>
            <span className="font-bold text-orange-700 underline">{showExempt ? "접기" : "고치기"}</span>
          </button>
          {showExempt && (
            <>
              <ul className="mt-2 divide-y divide-stone-200 text-sm">
                {r.exempt.map((e) => (
                  <li key={e.tx.id} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1 py-2">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        <span className="num">{md(e.tx.date)}</span> {cardPayee(e.tx.payee)}
                      </p>
                      <p className="text-xs text-stone-500">{e.reason}</p>
                    </div>
                    <span className="num whitespace-nowrap text-right font-bold">{won(e.tx.out)}</span>
                    <div className="col-span-2 flex flex-wrap gap-1.5">
                      <button className="btn-primary whitespace-nowrap px-2 py-1 text-xs" onClick={() => onAddReceipt(e.tx)}>
                        영수증 넣기
                      </button>
                      {e.manual && (
                        <button className="btn-ghost whitespace-nowrap px-2 py-1 text-xs" onClick={() => undoExempt(e)}>
                          {e.reason.startsWith("늘") ? "이 거래처 ‘늘 필요 없음’ 풀기" : "필요 없음 되돌리기"}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-[11px] text-stone-500">
                영수증을 넣으면 금액이 맞는 결제는 저절로 “영수증과 맞음”으로 옮겨 가요. “손익에 안 넣음”·“청구서로 대신”은 올리기 탭에서 분류를 바꾸면 풀려요.
              </p>
            </>
          )}
        </div>
      )}

      <button className="text-xs text-stone-500 underline" onClick={() => setShowDone((v) => !v)}>
        {showDone ? "맞춘 결과 접기" : "맞춘 결과 보기 (영수증과 맞음 · 필요 없음 · 취소)"}
      </button>
      {showDone && (
        <div className="space-y-3 text-xs">
          {r.matched.length > 0 && (
            <div>
              <p className="mb-1 font-semibold text-stone-500">영수증과 맞음 {r.matched.length}건</p>
              <ul className="num divide-y divide-stone-100">
                {r.matched.map((m) => (
                  <li key={m.tx.id} className="flex justify-between gap-2 py-1">
                    <span>
                      {md(m.tx.date)} {cardPayee(m.tx.payee)}
                    </span>
                    <span className="text-stone-500">→ {m.purchases.map((p) => `${md(p.date)} ${p.vendor}`).join(" + ")}</span>
                    <span className="w-20 text-right">{won(m.tx.out)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {r.exempt.length > 0 && <p className="text-stone-500">영수증 필요 없음 {r.exempt.length}건은 위 “필요 없음으로 둔 결제 — 고치기”에서 보고 고쳐요.</p>}
          {r.cancelled.length > 0 && (
            <div>
              <p className="mb-1 font-semibold text-stone-500">카드 취소로 빠진 결제 {r.cancelled.length}건</p>
              <ul className="num divide-y divide-stone-100">
                {r.cancelled.map((c) => (
                  <li key={c.tx.id} className="flex justify-between gap-2 py-1">
                    <span>
                      {md(c.tx.date)} {cardPayee(c.tx.payee)}
                    </span>
                    <span className="text-stone-500">
                      {won(c.tx.out)} → 취소 {md(c.cancel.date)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
