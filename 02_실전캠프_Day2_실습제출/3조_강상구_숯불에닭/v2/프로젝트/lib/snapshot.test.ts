import { describe, expect, it } from "vitest";
import { diffSummary, pack, summarize, unpack } from "./snapshot";
import { emptyData, type LocalData } from "./storage/local";

const sample = (): LocalData => ({
  ...emptyData(),
  transactions: [
    { id: "a", month: "2026-10", date: "2026-10-01", payee: "가짜거래처", out: 1000, in: 0, source: "bank", major: null, minor: null, channel: null, review: null },
    { id: "b", month: "2026-11", date: "2026-11-02", payee: "가짜입금", out: 0, in: 5000, source: "bank", major: null, minor: null, channel: null, review: null },
  ] as LocalData["transactions"],
  dailySales: [{ date: "2026-11-02", channel: "hall" as never, amount: 7000 }],
});

describe("폰 보기 사본", () => {
  it("압축했다 풀면 글자 하나까지 같다 (한글 포함)", () => {
    const text = JSON.stringify(sample()) + "한글".repeat(5000);
    expect(unpack(pack(text))).toBe(text);
  });
  it("월별 합계를 센다", () => {
    const s = summarize(sample());
    expect(s.counts.transactions).toBe(2);
    expect(s.months).toEqual([
      { month: "2026-10", tx: 1, out: 1000, in: 0, sales: 0 },
      { month: "2026-11", tx: 1, out: 0, in: 5000, sales: 7000 },
    ]);
  });
  it("같으면 차이 없음, 다르면 알려 준다", () => {
    const a = summarize(sample());
    expect(diffSummary(a, a)).toEqual([]);
    const d = sample();
    d.transactions[0].out = 999;
    expect(diffSummary(a, summarize(d))).toEqual(["2026-10 합계 다름"]);
  });
});
