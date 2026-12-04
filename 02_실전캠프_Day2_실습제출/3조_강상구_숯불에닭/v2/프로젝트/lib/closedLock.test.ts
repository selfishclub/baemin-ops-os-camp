import { describe, expect, it } from "vitest";
import { closedMonthChanges, ClosedMonthError, assertClosedUnchanged, closingDrift, snapshotOf } from "./closedLock";
import { closeMonth, unlockMonth } from "./month";
import { emptyData, type LocalData } from "./storage/local";
import type { Pnl } from "./pnl";
import type { Transaction } from "./types";

const tx = (id: string, date: string, out: number): Transaction =>
  ({ id, date, month: date.slice(0, 7), payee: "x", out, in: 0, source: "bank", major: "매출원가", minor: "원재료비", channel: null, review: null }) as Transaction;

const base = (): LocalData => ({
  ...emptyData(),
  transactions: [tx("a", "2026-09-10", 1000), tx("b", "2026-10-10", 2000)],
  dailySales: [{ date: "2026-09-10", channel: "card_kb", amount: 5000 }],
  settings: [{ key: "purchases_2026-09", value: [{ id: "p1", date: "2026-09-27", vendor: "v", lines: [] }] }],
  closings: [{ month: "2026-09", closedAt: "2026-10-01T00:00:00Z", edits: [] }],
});

describe("마감한 달은 잠근다", () => {
  it("마감한 달의 매입 영수증을 지우면 막는다 (2026-09-27 사이갈비 줄)", () => {
    const b = base();
    const a = { ...b, settings: [{ key: "purchases_2026-09", value: [] }] };
    expect(closedMonthChanges(b, a)).toEqual([{ month: "2026-09", parts: ["매입 영수증"] }]);
    expect(() => assertClosedUnchanged(b, a)).toThrow(ClosedMonthError);
  });
  it("마감한 달의 통장 줄·매출을 바꾸거나 새로 넣어도 막는다", () => {
    const b = base();
    const a = { ...b, transactions: [...b.transactions, tx("c", "2026-09-30", 500)], dailySales: [] };
    expect(closedMonthChanges(b, a)[0].parts).toEqual(["통장 줄", "일별 매출"]);
  });
  it("마감 안 한 달은 마음대로 고친다", () => {
    const b = base();
    const a = { ...b, transactions: b.transactions.map((t) => (t.id === "b" ? { ...t, out: 9999 } : t)) };
    expect(closedMonthChanges(b, a)).toEqual([]);
  });
  it("같은 값을 다시 넣는 것(농협 7일치 다시 받기)은 바뀐 게 아니다", () => {
    const b = base();
    const a = { ...b, transactions: [...b.transactions.map((t) => ({ ...t }))].reverse() };
    expect(closedMonthChanges(b, a)).toEqual([]);
  });
  it("마감을 풀면 고칠 수 있다", () => {
    const b = base();
    const unlocked = { ...b, closings: [unlockMonth(b.closings[0])] };
    const a = { ...unlocked, settings: [{ key: "purchases_2026-09", value: [] }] };
    expect(closedMonthChanges(unlocked, a)).toEqual([]);
    expect(unlocked.closings[0].edits.at(-1)?.what).toBe("마감 풀기");
  });
});

const pnl = (profit: number, cost: number): Pnl =>
  ({ revenue: 100, operatingProfit: profit, lines: [{ label: "매출액", amount: 100, pct: 100, kind: "revenue" }, { label: "매출원가", amount: cost, pct: null, kind: "cost" }, { label: "매출총이익", amount: 100 - cost, pct: null, kind: "subtotal" }] }) as unknown as Pnl;

describe("마감 숫자", () => {
  it("마감할 때 손익을 저장하고, 다시 세어 다르면 어느 줄이 얼마나 바뀌었는지 알려 준다", () => {
    const c = closeMonth("2026-09", null, new Date("2026-12-05T00:00:00Z"), snapshotOf(pnl(10_418_965, 16_144_980)));
    expect(c.snapshot?.operatingProfit).toBe(10_418_965);
    expect(closingDrift(c, pnl(10_418_965, 16_144_980))).toBeNull();
    expect(closingDrift(c, pnl(6_215_942, 20_348_003))).toEqual({
      before: 10_418_965,
      after: 6_215_942,
      lines: [{ label: "매출원가", before: 16_144_980, after: 20_348_003 }],
    });
  });
  it("다시 마감하면 숫자를 바꾸고 기록을 남긴다", () => {
    const first = closeMonth("2026-09", null, new Date("2026-10-01T00:00:00Z"), snapshotOf(pnl(6_215_942, 20_348_003)));
    const again = closeMonth("2026-09", unlockMonth(first), new Date("2026-12-05T00:00:00Z"), snapshotOf(pnl(10_418_965, 16_144_980)));
    expect(again.snapshot?.operatingProfit).toBe(10_418_965);
    expect(again.edits.at(-1)?.what).toBe("다시 마감 — 영업이익 6,215,942 → 10,418,965");
  });
});
