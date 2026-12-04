// 마감한 달 지키기 (2026-12-05 사장님 요청: "월 마감을 했는데 왜 고쳤을까? 앞으로 이런 일이 없게해 — 더 엄격하게")
//
// 9월을 10/1에 마감했는데, 그 뒤로 영수증 추가·삭제와 손익 계산 방식 변경(12/2 외상 재료비)으로 9월 숫자가
// 1,042만 → 622만 → 1,042만으로 조용히 바뀌었다. 마감은 날짜만 적고 숫자도, 자료도 지키지 않았다.
//
// 1) 잠금: 마감한 달의 자료(통장 줄·일별 매출·근무·채널 매출·그 달 이름이 붙은 설정 — 매입 영수증 등)는
//    저장소가 바꾸기를 거절한다 (LocalStore.update). 고치려면 손익 탭 「마감 풀기」를 먼저 누른다.
//    같은 값을 다시 쓰는 것(농협 7일치 다시 받기)은 바뀐 게 아니라 통과한다.
// 2) 마감 숫자: 마감할 때 손익을 같이 저장한다. 자료가 잠겨 있어도 계산 방식·시급·고정비처럼 달을 가리지 않는
//    설정이 바뀌면 숫자가 달라질 수 있어서, 다시 센 값이 다르면 손익 화면이 빨간 띠로 알린다 (closingDrift).
import type { Pnl } from "./pnl";
import type { LocalData } from "./storage/local";
import { ClosedMonthError } from "./storage/errors";
import type { ClosingSnapshot, Month, MonthClosing } from "./types";
export { ClosedMonthError };

const SETTING_PART: [RegExp, string][] = [
  [/^purchases_/, "매입 영수증"],
  [/^stock_count_/, "재고조사"],
];

const stable = (xs: unknown[]) => xs.map((x) => JSON.stringify(x)).sort().join("\n");

/** 한 달 자료를 부분별로 — 순서는 상관없이 내용이 같으면 같은 글이 된다 */
function monthParts(d: LocalData, m: Month): [string, string][] {
  const parts: [string, string][] = [
    ["통장 줄", stable(d.transactions.filter((t) => (t.month ?? t.date.slice(0, 7)) === m))],
    ["채널 매출", stable(d.channelSales.filter((s) => s.month === m))],
    ["일별 매출", stable(d.dailySales.filter((s) => s.date.startsWith(m)))],
    ["근무", stable(d.shifts.filter((s) => s.date.startsWith(m)))],
  ];
  for (const s of d.settings) {
    if (!s.key.endsWith(m)) continue;
    const name = SETTING_PART.find(([re]) => re.test(s.key))?.[1] ?? s.key;
    parts.push([name, JSON.stringify(s.value)]);
  }
  return parts;
}

const closedSet = (d: LocalData) => new Set(d.closings.filter((c) => c.closedAt).map((c) => c.month));

/** 쓰기 전(before)에도, 쓴 뒤(after)에도 마감인 달 중 자료가 바뀐 달 */
export function closedMonthChanges(before: LocalData, after: LocalData): { month: Month; parts: string[] }[] {
  const still = closedSet(after);
  const out: { month: Month; parts: string[] }[] = [];
  for (const m of closedSet(before)) {
    if (!still.has(m)) continue; // 이번 쓰기가 마감을 푸는 것
    const a = new Map(monthParts(before, m));
    const b = new Map(monthParts(after, m));
    const parts = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
    if (parts.length) out.push({ month: m, parts });
  }
  return out;
}

export function assertClosedUnchanged(before: LocalData, after: LocalData): void {
  const changes = closedMonthChanges(before, after);
  if (changes.length) throw new ClosedMonthError(changes);
}

// 마감 숫자에 남기는 줄: 매출과 비용 줄만 (매출총이익·경영주수입 같은 중간 합계는 여기서 다시 나온다)
const kept = (p: Pnl) => p.lines.filter((l) => l.kind === "revenue" || l.kind === "cost");

export function snapshotOf(p: Pnl, now = new Date()): ClosingSnapshot {
  return { at: now.toISOString(), revenue: p.revenue, operatingProfit: p.operatingProfit, lines: kept(p).map((l) => ({ label: l.label, amount: l.amount })) };
}

export interface ClosingDrift {
  before: number; // 마감 때 영업이익
  after: number; // 지금 다시 센 영업이익
  lines: { label: string; before: number; after: number }[]; // 달라진 줄
}

/** 마감 숫자와 지금 계산이 다르면 무엇이 달라졌는지 (같으면 null). 1원 미만 반올림 차이는 무시 */
export function closingDrift(c: MonthClosing | null | undefined, p: Pnl): ClosingDrift | null {
  const s = c?.closedAt ? c.snapshot : undefined;
  if (!s) return null;
  const now = new Map(kept(p).map((l) => [l.label, l.amount]));
  const labels = [...new Set([...s.lines.map((l) => l.label), ...now.keys()])];
  const lines = labels
    .map((label) => ({ label, before: s.lines.find((l) => l.label === label)?.amount ?? 0, after: now.get(label) ?? 0 }))
    .filter((l) => Math.abs(l.before - l.after) >= 1);
  if (Math.abs(s.operatingProfit - p.operatingProfit) < 1 && lines.length === 0) return null;
  return { before: s.operatingProfit, after: p.operatingProfit, lines };
}
