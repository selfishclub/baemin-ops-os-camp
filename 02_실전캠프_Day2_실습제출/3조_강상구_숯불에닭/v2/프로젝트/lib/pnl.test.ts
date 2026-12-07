import { describe, expect, it } from "vitest";
import { computePnl, salesStartLate } from "./pnl";
import type { Major } from "./categories";
import type { ChannelSale, Transaction } from "./types";

describe("아직 안 낸 재료비", () => {
  const tx = (payee: string, out: number, major: Major, minor: string): Transaction => ({
    id: payee, month: "2026-09", date: "2026-09-10", payee, out, in: 0, source: "bank", major, minor, channel: null, review: null,
  });
  const sales: ChannelSale[] = [{ month: "2026-09", channel: "hall_card", name: "홀", orders: 10_000_000, deposit: 9_900_000, count: 100 }];
  const txs = [tx("가나식품", 3_000_000, "매출원가", "원재료비")];

  it("매입 영수증이 통장보다 많으면 그 차이를 원가에 더한다", () => {
    const p = computePnl(txs, sales, undefined, 4_500_000);
    expect(p.materialUnpaid).toBe(1_500_000);
    const cost = p.lines.find((l) => l.label === "매출원가")!;
    expect(cost.amount).toBe(4_500_000);
    expect(cost.minors?.find((m) => m.label === "아직 안 낸 재료비 (외상)")?.amount).toBe(1_500_000);
  });

  it("통장이 더 많으면 더하지 않는다 (지난달 대금까지 낸 달)", () => {
    const p = computePnl(txs, sales, undefined, 2_000_000);
    expect(p.materialUnpaid).toBe(0);
    expect(p.lines.find((l) => l.label === "매출원가")!.amount).toBe(3_000_000);
  });

  it("매입 영수증을 안 넣었으면 예전처럼 통장 기준", () => {
    const p = computePnl(txs, sales);
    expect(p.materialUnpaid).toBe(0);
    expect(p.lines.find((l) => l.label === "매출원가")!.amount).toBe(3_000_000);
  });

  it("그만큼 영업이익이 줄어든다", () => {
    const before = computePnl(txs, sales).operatingProfit;
    const after = computePnl(txs, sales, undefined, 4_500_000).operatingProfit;
    expect(before - after).toBe(1_500_000);
  });
});

describe("아직 안 낸 고정비", () => {
  const sales2: ChannelSale[] = [{ month: "2026-09", channel: "hall_cash", name: "홀", orders: 10_000_000, deposit: 9_900_000, count: 100 }];
  const gap = (name: string, minor: string, amount: number, paid = 0) => ({
    cost: { id: name, name, payeeKeyword: name, major: "영업비" as Major, minor, amount, active: true },
    amount,
    paid,
    gap: Math.max(0, amount - paid),
    confirmed: true,
  });

  it("안 나간 만큼 그 소분류에 더한다", () => {
    const p = computePnl([], sales2, undefined, 0, [gap("가짜불판", "지급수수료", 350_000), gap("가짜가스", "수도광열비", 223_020)]);
    const op = p.lines.find((l) => l.label === "영업비")!;
    expect(p.fixedUnpaid).toBe(573_020);
    expect(op.amount).toBe(573_020);
    expect(op.minors?.find((m) => m.label === "지급수수료")?.amount).toBe(350_000);
    expect(op.minors?.find((m) => m.label === "수도광열비")?.amount).toBe(223_020);
  });

  it("이미 통장에서 나갔으면 더하지 않는다", () => {
    const p = computePnl([], sales2, undefined, 0, [gap("가짜불판", "지급수수료", 350_000, 350_000)]);
    expect(p.fixedUnpaid).toBe(0);
    expect(p.lines.find((l) => l.label === "영업비")!.amount).toBe(0);
  });

  it("그만큼 영업이익이 줄어든다", () => {
    const before = computePnl([], sales2).operatingProfit;
    const after = computePnl([], sales2, undefined, 0, [gap("가짜불판", "지급수수료", 350_000)]).operatingProfit;
    expect(before - after).toBe(350_000);
  });
});

describe("나눠 분류한 줄로 손익 내기", () => {
  const sales3: ChannelSale[] = [{ month: "2026-09", channel: "hall_cash", name: "홀", orders: 10_000_000, deposit: 9_900_000, count: 100 }];
  const bill: Transaction = {
    id: "b1", month: "2026-09", date: "2026-09-30", payee: "가짜관리사무소", out: 494_440, in: 0,
    source: "bank", major: "임대료", minor: "관리비", channel: null, review: null,
    splits: [
      { major: "임대료", minor: "관리비", amount: 264_000 },
      { major: "영업비", minor: "수도광열비", amount: 230_440 },
    ],
  };

  it("나눈 대로 각 항목에 들어간다", () => {
    const p = computePnl([bill], sales3);
    expect(p.lines.find((l) => l.label === "임대료")!.amount).toBe(264_000);
    expect(p.lines.find((l) => l.label === "영업비")!.amount).toBe(230_440);
  });

  it("나눠도 영업이익은 그대로다", () => {
    const plain = { ...bill, splits: undefined };
    expect(computePnl([bill], sales3).operatingProfit).toBe(computePnl([plain], sales3).operatingProfit);
  });

  it("개인 몫을 제외로 나누면 그만큼 손익에서 빠진다", () => {
    const mart: Transaction = { ...bill, id: "m1", payee: "가짜마트", out: 70_430, major: "매출원가", minor: "원재료비",
      splits: [{ major: "매출원가", minor: "원재료비", amount: 63_950 }, { major: "제외", minor: "손익에 안 넣음", amount: 6_480 }] };
    const p = computePnl([mart], sales3);
    expect(p.lines.find((l) => l.label === "매출원가")!.amount).toBe(63_950);
    expect(p.excluded.out).toBe(6_480);
  });
});

describe("어림값 목록 (확정 아님)", () => {
  const tx = (payee: string, out: number, major: Major, minor: string): Transaction => ({
    id: payee, month: "2026-09", date: "2026-09-10", payee, out, in: 0, source: "bank", major, minor, channel: null, review: null,
  });
  const sales: ChannelSale[] = [{ month: "2026-09", channel: "hall_card", name: "홀", orders: 10_000_000, deposit: 9_900_000, count: 100 }];

  it("인건비·외상 재료비·고정비 어림을 줄마다 모은다", () => {
    const gas = { id: "g", name: "도시가스", payeeKeyword: "도시가스", major: "영업비" as Major, minor: "수도광열비", amount: 300_000, active: true };
    const p = computePnl([tx("가나식품", 1_000_000, "매출원가", "원재료비")], sales, { hourly: 1_500_000, salary: 0, insurance: 0 }, 1_200_000, [{ cost: gas, amount: 300_000, paid: 0, gap: 300_000, confirmed: true }]);
    expect(p.estimates).toEqual([
      { kind: "labor", major: "노무관리비", what: "아직 안 나간 인건비", amount: 1_500_000, confirmed: false },
      { kind: "material", major: "매출원가", what: "아직 안 낸 재료비 (외상)", amount: 200_000, confirmed: true },
      { kind: "fixed", major: "영업비", what: "도시가스", minor: "수도광열비", amount: 300_000, confirmed: true },
    ]);
    expect(p.laborUnpaid).toBe(1_500_000);
  });

  it("다 통장에 있으면 어림이 없다", () => {
    expect(computePnl([tx("가나식품", 1_000_000, "매출원가", "원재료비")], sales).estimates).toEqual([]);
  });
});

describe("공급가 손익 (부가세 뺀 금액) — 2026-10-26", () => {
  const tx = (payee: string, out: number, major: Major, minor: string): Transaction => ({
    id: payee, month: "2026-10", date: "2026-10-10", payee, out, in: 0, source: "bank", major, minor, channel: null, review: null,
  });
  const sales: ChannelSale[] = [{ month: "2026-10", channel: "hall_card", name: "홀", orders: 11_000_000, deposit: 10_900_000, count: 100 }];
  const txs = [
    tx("임대인", 2_200_000, "임대료", "임대료"), // 부가세 있음 → 2,000,000
    tx("알바", 3_000_000, "노무관리비", "노무관리비급여"), // 부가세 없음
    tx("주유소", 110_000, "영업비", "차량유지관리비"), // 공제 안 됨 → 그대로
    tx("세무서", 1_450_660, "세금과공과", "부가세"), // 낸 부가세 → 손익에서 뺌
    tx("으뜸", 1_000_000, "매출원가", "원재료비"),
  ];
  const vat = { materialSupplyRatio: 0.95, deemedInput: 50_000, taxFreeMaterial: 729_000 };

  it("매출 ÷1.1, 공제되는 비용만 ÷1.1, 낸 부가세는 빼고 따로", () => {
    const p = computePnl(txs, sales, undefined, 0, [], vat);
    expect(p.vatBasis).toBe("공급가");
    expect(p.revenue).toBe(10_000_000);
    const line = (l: string) => p.lines.find((x) => x.label === l)!.amount;
    expect(line("임대료")).toBe(2_000_000);
    expect(line("노무관리비")).toBe(3_000_000);
    expect(line("세금과공과")).toBe(-143_000); // 카드 매출 세액공제 (부가세에서 깎아 줌)는 이익에 더한다
    expect(p.lines.find((x) => x.label === "영업비")!.minors?.find((m) => m.label === "카드수수료")?.amount).toBe(97_900); // 11,000,000 × 0.89%
    expect(line("매출원가")).toBe(950_000 - 50_000); // 공급가 비율 × − 의제매입
    // 카드 매출 11,000,000 × 1.3% = 143,000 (한 달 한도 833,333 안)
    expect(p.vat).toMatchObject({ output: 1_000_000, input: 200_000 + 50_000, inputSource: "어림", inputCard: null, deemed: 50_000, cardCredit: 143_000, due: 700_000 - 143_000, paid: 1_450_660 });
    expect(p.vat).toMatchObject({ salesGross: 11_000_000, cardBase: 11_000_000, invoiceSupply: null });
  });
  it("vat 없이 부르면 예전과 같다 (부가세 포함, 낸 부가세는 세금과공과)", () => {
    const p = computePnl(txs, sales);
    expect([p.revenue, p.vat, p.lines.find((x) => x.label === "세금과공과")!.amount]).toEqual([11_000_000, null, 1_450_660]);
  });
});

describe("장부를 달 중간에 시작한 달", () => {
  it("일별 매출이 4일 이후부터만 있으면 통장 입금액으로 본다", () => {
    expect(salesStartLate("2026-08", [{ date: "2026-08-27" }, { date: "2026-08-31" }])).toBe(true);
    expect(salesStartLate("2026-11", [{ date: "2026-11-01" }])).toBe(false);
    expect(salesStartLate("2026-07", [])).toBe(false);
  });
});
