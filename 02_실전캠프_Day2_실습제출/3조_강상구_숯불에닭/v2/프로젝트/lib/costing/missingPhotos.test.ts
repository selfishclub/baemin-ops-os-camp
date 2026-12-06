import { describe, expect, it } from "vitest";
import { missingPhotos } from "./missingPhotos";
import type { Purchase } from "./purchases";

const pu = (id: string, extra: Partial<Purchase> = {}): Purchase => ({ id, date: "2026-12-03", vendor: "v", lines: [], discount: 0, ...extra });

describe("사진 없는 영수증", () => {
  it("사진이 한 장도 없는 영수증만 고른다 (12/3 홈마트처럼 숫자만 넣은 것)", () => {
    const list = [pu("a"), pu("b"), pu("c")];
    expect(missingPhotos(list, { a: 1, c: 0 }).map((p) => p.id)).toEqual(["b", "c"]);
  });
  it("「사진 없이 둠」으로 둔 영수증(쿠팡 온라인 주문)은 빼고 센다", () => {
    expect(missingPhotos([pu("a", { noPhoto: true }), pu("b")], {}).map((p) => p.id)).toEqual(["b"]);
  });
});
