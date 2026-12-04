// 손익의 "아직 안 낸 재료비 (외상)"를 거래처별로 센다.
//
// 예전에는 "그 달 영수증 재료비 합계 − 통장 재료비 합계" 한 숫자로 셌다. 그러면 영수증 없이 통장에서만 나간
// 재료비(영수증을 아직 안 넣은 홈마트·쿠팡 결제)가 다른 거래처의 진짜 외상을 깎아 먹는다.
// (2026-11: 삼우·코카콜라·롯데칠성 외상 590,300원이 홈마트·쿠팡 영수증 빠진 결제에 상쇄돼 233,750원만 잡혔다.)
//
// 그래서 거래처마다 따로 센다.
//  1) 체크카드 결제와 짝이 맞은 영수증은 그 자리에서 낸 것 — 외상이 아니다 (receiptMatch)
//  2) 남은 영수증의 재료비(부가세 포함)를 거래처별로 더한다
//  3) 남은 통장 재료비 출금을 이름이 겹치는 거래처의 낸 돈으로 뺀다 (lib/payables.ts 와 같은 이름 맞추기)
//  4) 거래처마다 max(0, 영수증 − 낸 돈)을 더한 것이 외상. 이름이 안 맞는 출금은 어느 거래처 외상도 깎지 않는다
import { vendorKey } from "../payables";
import { expandSplits } from "../txSplit";
import type { Transaction } from "../types";
import { lineGrossPaid, type Purchase } from "./purchases";
import { cardPayee, isCardTx, matchCardReceipts } from "./receiptMatch";

const isMaterialLine = (category: string) => category === "원재료비" || category === "기타재료비";

export interface VendorUnpaid {
  key: string;
  vendor: string;
  billed: number; // 카드로 바로 내지 않은 영수증의 재료비 (부가세 포함)
  paid: number; // 이 거래처 이름으로 나간 통장 재료비
  unpaid: number; // max(0, billed − paid)
}

/** 통장 받는 사람 → 거래처 맞추기용 이름 (NH콕송금·NH체크·KCP- 같은 앞말, "강상구_코카"의 "강상구_" 같은 보낸 사람 메모를 뗀다) */
const payeeKey = (t: Transaction) =>
  vendorKey((isCardTx(t) ? cardPayee(t.payee) : t.payee.replace(/^NH\S*\s*/, "")).replace(/^KCP-?/i, "").replace(/^[^_\s]+_(?=\S)/, ""));

/** 같은 거래처를 다른 이름으로 적은 것 묶기: 한 이름이 다른 이름 안에 통째로 들어 있으면(그루온 ⊂ 본사그루온) 짧은 쪽으로 모은다.
 *  (2026-09: 영수증 "(주)그루온"·"주류"와 "본사(그루온)"·"(유)청주주류"가 갈려, 송금은 한쪽에만 붙고 다른 쪽이 통째 외상으로 남았다 — 9월 외상 455만 원) */
function canonicalKeys(keys: string[]): Map<string, string> {
  const shortFirst = [...keys].sort((a, b) => a.length - b.length);
  const out = new Map<string, string>();
  for (const k of shortFirst) out.set(k, shortFirst.find((s) => s.length >= 2 && s !== k && k.includes(s) && out.get(s) === s) ?? k);
  return out;
}

function findVendor(payee: string, keys: string[]): string | undefined {
  if (payee.length < 2) return undefined;
  // 긴 이름부터: "홈마트청주점"이 "홈마트"보다 먼저
  return keys.find((k) => payee.includes(k) || (payee.length >= 3 && k.includes(payee)) || k.startsWith(payee));
}

/**
 * settled: 미지급금 카드의 「여기까지 다 냈어요」 (payables_v1.settled, 거래처 key → 날짜).
 * 그 날까지의 영수증은 낸 것으로 본다 — 현금으로 냈거나, 다른 거래처 송금에 섞여 나갔거나, 공병·에누리로 금액이 조금 다를 때.
 */
export function materialUnpaidByVendor(purchases: Purchase[], txs: Transaction[], settled: Record<string, string> = {}): { total: number; rows: VendorUnpaid[] } {
  const card = matchCardReceipts(txs, purchases);
  const cardPaid = new Set(card.matched.flatMap((m) => m.purchases.map((p) => p.id)));
  const cardTx = new Set(card.matched.map((m) => m.tx.id));

  const rows = new Map<string, VendorUnpaid>();
  const canon = canonicalKeys([...new Set([...purchases.map((p) => vendorKey(p.vendor)), ...Object.keys(settled).map(vendorKey)].filter(Boolean))]);
  const settledUntil = new Map<string, string>();
  for (const [k, date] of Object.entries(settled)) {
    const c = canon.get(vendorKey(k)) ?? vendorKey(k);
    if (date > (settledUntil.get(c) ?? "")) settledUntil.set(c, date);
  }
  for (const p of purchases) {
    if (cardPaid.has(p.id)) continue;
    const billed = (p.lines ?? []).filter((l) => isMaterialLine(l.category)).reduce((a, l) => a + lineGrossPaid(p, l), 0);
    if (billed <= 0) continue;
    const raw = vendorKey(p.vendor);
    if (!raw) continue;
    const key = canon.get(raw) ?? raw;
    if (p.date <= (settledUntil.get(key) ?? "")) continue;
    const r = rows.get(key) ?? { key, vendor: p.vendor, billed: 0, paid: 0, unpaid: 0 };
    r.billed += billed;
    rows.set(key, r);
  }

  const keys = [...rows.keys()].sort((a, b) => b.length - a.length);
  for (const t of expandSplits(txs)) {
    if (t.major !== "매출원가") continue;
    if (cardTx.has(t.id.split("#")[0])) continue; // 영수증과 짝이 맞은 카드 결제는 위에서 이미 셈
    const amount = t.out - t.in;
    if (amount <= 0) continue;
    const key = findVendor(payeeKey(t), keys);
    if (key && t.date > (settledUntil.get(key) ?? "")) rows.get(key)!.paid += amount; // 다 냈다고 한 날까지의 이체는 그 전 영수증에 쓰였다
  }

  const list = [...rows.values()].map((r) => ({ ...r, billed: Math.round(r.billed), unpaid: Math.max(0, Math.round(r.billed - r.paid)) }));
  list.sort((a, b) => b.unpaid - a.unpaid);
  return { total: list.reduce((a, r) => a + r.unpaid, 0), rows: list };
}
