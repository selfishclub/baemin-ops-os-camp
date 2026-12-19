import { describe, expect, it } from "vitest";
import { EmptyPhotoError, isEmptyPhoto } from "./photos";

// 2026-12-19: 0바이트 사진 11장이 "사진 있음"으로 세어져 두 달 동안 아무도 몰랐다
describe("isEmptyPhoto", () => {
  it("내용이 빈 사진은 빈 사진이다", () => {
    expect(isEmptyPhoto({ size: 0, blob: new Blob([]) })).toBe(true);
    expect(isEmptyPhoto({ size: 0, blob: null })).toBe(true);
    expect(isEmptyPhoto({ size: 10 })).toBe(true); // 블롭이 아예 없음
  });
  it("내용이 있는 사진은 빈 사진이 아니다", () => {
    expect(isEmptyPhoto({ size: 3, blob: new Blob(["abc"]) })).toBe(false);
  });
});

describe("EmptyPhotoError", () => {
  it("어느 파일인지와 다시 올려 달라는 말을 담는다", () => {
    const e = new EmptyPhotoError("KakaoTalk_1.jpg");
    expect(e.message).toContain("KakaoTalk_1.jpg");
    expect(e.message).toContain("다시 올려");
  });
});
