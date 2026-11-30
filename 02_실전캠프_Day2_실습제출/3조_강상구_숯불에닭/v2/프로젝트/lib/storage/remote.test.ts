import { afterEach, describe, expect, it } from "vitest";
import { StorageReadOnlyError } from "./errors";
import { emptyData, inspectLocal, loadRemoteLedger, LocalStore, resetLocalBackend, writeLocal } from "./local";

// 폰 보기: 받아 온 사본은 읽히고, 쓰기는 전부 막힌다. 가상 데이터.
describe("폰 보기 사본 (remote)", () => {
  afterEach(() => resetLocalBackend());

  it("사본을 읽는다", async () => {
    const d = { ...emptyData(), staff: [{ id: "s1", name: "가짜", wage: 1 } as never] };
    loadRemoteLedger(JSON.stringify(d));
    const r = inspectLocal();
    expect(r.ok && r.data.staff.length).toBe(1);
    expect(await new LocalStore("viewer").listStaff()).toHaveLength(1);
  });

  it("저장은 보기 전용 오류로 막힌다", async () => {
    loadRemoteLedger(JSON.stringify(emptyData()));
    const store = new LocalStore("viewer");
    await expect(store.saveSetting("x", 1)).rejects.toBeInstanceOf(StorageReadOnlyError);
    await expect(writeLocal(emptyData())).rejects.toBeInstanceOf(StorageReadOnlyError);
  });
});
