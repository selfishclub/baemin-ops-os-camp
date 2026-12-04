import { describe, expect, it } from "vitest";
import type { Transaction } from "../types";
import { materialUnpaidByVendor } from "./materialUnpaid";
import type { Purchase } from "./purchases";

const pu = (id: string, date: string, vendor: string, amount: number, extra: Partial<Purchase> = {}): Purchase => ({
  id, date, vendor, discount: 0, lines: [{ name: "재료", unitPrice: amount, qty: 1, amount, category: "원재료비", itemId: null, itemQty: 0 }], ...extra,
});
const tx = (id: string, date: string, payee: string, out: number, extra: Partial<Transaction> = {}): Transaction =>
  ({ id, date, payee, out, in: 0, month: date.slice(0, 7), source: "bank", major: "매출원가", minor: "원재료비", channel: null, review: null, ...extra }) as Transaction;

describe("외상 재료비를 거래처별로 센다", () => {
  it("영수증 없는 결제가 다른 거래처 외상을 깎지 않는다 (2026-11 삼우·코카콜라)", () => {
    const purchases = [pu("a", "2026-11-02", "삼우상사", 387_000), pu("b", "2026-11-11", "코카콜라음료", 143_900), pu("c", "2026-11-04", "홈마트(청주점)", 102_740)];
    const txs = [
      tx("1", "2026-11-04", "NH체크 홈마트", 102_740), // 영수증과 짝
      tx("2", "2026-11-24", "NH체크 홈마트", 147_390), // 영수증 없음
      tx("3", "2026-11-28", "NH체크 쿠팡(주)", 62_130), // 영수증 없음
    ];
    const r = materialUnpaidByVendor(purchases, txs);
    expect(r.total).toBe(387_000 + 143_900);
    // 예전 방식(합계끼리 뺄셈)이었으면 633,640 − 312,260 = 321,380 만 잡혔다
  });
  it("송금으로 미리 낸 거래처는 외상이 아니다 (그루온 11/24 송금 → 11/25 명세표)", () => {
    const purchases = [pu("g", "2026-11-25", "(주)그루온", 478_500, { vat: 47_850, vatExcluded: true })];
    const txs = [tx("1", "2026-11-24", "NH콕송금 주식회사그루온", 526_350)];
    expect(materialUnpaidByVendor(purchases, txs).total).toBe(0);
  });
  it("일부만 낸 거래처는 남은 만큼만", () => {
    const purchases = [pu("a", "2026-11-03", "으뜸식품", 500_000), pu("b", "2026-11-20", "으뜸식품", 300_000)];
    const txs = [tx("1", "2026-11-15", "NH콕송금 주식회사 으뜸식품", 500_000)];
    expect(materialUnpaidByVendor(purchases, txs).rows[0]).toMatchObject({ key: "으뜸식품", billed: 800_000, paid: 500_000, unpaid: 300_000 });
  });
  it("같은 거래처를 두 이름으로 적어도 한 거래처로 센다 (2026-09 그루온·본사(그루온), 주류·(유)청주주류)", () => {
    const purchases = [
      pu("a", "2026-09-05", "(주)그루온", 1_000_000),
      pu("b", "2026-09-20", "본사(그루온)", 200_000),
      pu("c", "2026-09-10", "주류", 2_000_000),
      pu("d", "2026-09-25", "(유)청주주류", 500_000),
    ];
    const txs = [
      tx("1", "2026-09-06", "NH콕송금 주식회사그루온", 1_200_000),
      tx("2", "2026-09-30", "주류구매 유한회사 청주주류", 2_400_000),
    ];
    const r = materialUnpaidByVendor(purchases, txs);
    expect(r.total).toBe(100_000); // 주류 2,500,000 − 2,400,000. 그루온은 다 냄
    expect(r.rows.find((x) => x.key === "그루온")).toMatchObject({ billed: 1_200_000, paid: 1_200_000, unpaid: 0 });
  });
  it("메모가 붙은 송금(강상구_코카)도 그 거래처 낸 돈으로 본다", () => {
    const purchases = [pu("a", "2026-09-08", "코카콜라음료", 210_500)];
    const txs = [tx("1", "2026-09-10", "NH콕송금 강상구_코카", 210_500)];
    expect(materialUnpaidByVendor(purchases, txs).total).toBe(0);
  });
  it("미지급금에서 「여기까지 다 냈어요」를 누른 거래처는 그 날까지의 영수증을 외상으로 안 본다 (2026-09 주류·사이갈비)", () => {
    const purchases = [
      pu("a", "2026-09-17", "주류", 864_500),
      pu("b", "2026-09-27", "숯불에닭 다른 지점 (사이갈비)", 89_000),
      pu("c", "2026-10-03", "(유)청주주류", 100_000),
    ];
    const txs = [tx("1", "2026-09-30", "주류구매 유한회사 청주주류", 800_000)];
    expect(materialUnpaidByVendor(purchases, txs).total).toBe(64_500 + 89_000 + 100_000);
    const settled = { 청주주류: "2026-09-30", 숯불에닭다른지점사이갈비: "2026-09-30" };
    expect(materialUnpaidByVendor(purchases, txs, settled).total).toBe(100_000); // 10/3 영수증은 그 뒤라 남는다
  });
  it("재료가 아닌 줄(소모품·개인)은 외상에 안 넣는다", () => {
    const p = pu("a", "2026-11-30", "다이소", 0, { lines: [{ name: "수세미", unitPrice: 6_000, qty: 1, amount: 6_000, category: "소모품비", itemId: null, itemQty: 0 }] });
    expect(materialUnpaidByVendor([p], []).total).toBe(0);
  });
});
