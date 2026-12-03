import { describe, expect, it } from "vitest";
import type { Item, StockCount } from "./costing/types";
import { enqueue, overlay, settle } from "./stockQueue";
import { applyPicks, buildSheet, compareStaff, parseCount, type ShareEntry } from "./stockShare";

const item = (id: string, x: Partial<Item> = {}): Item => ({ id, name: `가짜${id}`, baseUnit: "kg", standardCost: 777, category: "meat", active: true, countable: true, packSize: 10, ...x });
const count = (lines: StockCount["lines"], month = "2026-12"): StockCount => ({ month, countedOn: "2026-12-31", lines });
const run = (e: ShareEntry[], o: { cur?: StockCount; prev?: StockCount; now?: Item[]; sent?: Item[] } = {}) => {
  const items = o.now ?? [item("a")];
  return compareStaff({ items, sheet: buildSheet(o.sent ?? items, new Map()), entries: e, current: o.cur ?? null, prev: o.prev ?? null, packSizes: new Map() });
};

describe("직원에게 보내는 품목표", () => {
  it("정한 칸만 있고 단가는 없다. 끈 품목·안 세는 품목은 뺀다", () => {
    const s = buildSheet([item("a"), item("b", { countable: false }), item("c", { active: false })], new Map());
    expect(s).toEqual([{ id: "a", name: "가짜a", group: "고기", unit: "kg", packSize: 10, packName: "박스" }]);
    expect(JSON.stringify(s)).not.toContain("777");
  });
});

describe("수량 읽기", () => {
  it("빈칸·0·소수·이상한 글자", () => {
    expect([" ", "0", "1.5", ".5", "1,5", "1.2.3", "-1", "100000"].map(parseCount)).toEqual([null, 0, 1.5, 0.5, "bad", "bad", "bad", "bad"]);
  });
});

describe("장부와 견주기", () => {
  it("장부에 없으면 골라 두고, 다르면 안 골라 두고, 같으면 숨긴다", () => {
    const e = [{ itemId: "a", packs: 2, units: 0 }];
    expect(run(e).rows[0]).toMatchObject({ staffQty: 20, currentQty: null, selected: true });
    expect(run(e, { cur: count([{ itemId: "a", packs: 1, units: 0 }]) }).rows[0]).toMatchObject({ currentQty: 10, selected: false });
    expect(run(e, { cur: count([{ itemId: "a", packs: null, units: 20 }]) })).toMatchObject({ rows: [], same: 1 });
  });
  it("안 센 것은 안 나오고 0은 나온다", () => {
    expect(run([]).rows).toHaveLength(0);
    expect(run([{ itemId: "a", packs: 0, units: null }]).rows[0].staffQty).toBe(0);
  });
  it("지난달의 3배 초과·3분의 1 미만·0", () => {
    const prev = count([{ itemId: "a", packs: null, units: 30 }], "2026-11");
    const f = (u: number) => run([{ itemId: "a", packs: null, units: u }], { prev }).rows[0].flag;
    expect([f(90), f(90.1), f(10), f(9.9), f(0)]).toEqual([null, "big", null, "small", "zero"]);
    expect(run([{ itemId: "a", packs: null, units: 999 }]).rows[0].flag).toBeNull();
  });
  it("박스 크기가 바뀌면 같은 수량이어도 보여 주고 고르지 않는다", () => {
    const r = run([{ itemId: "a", packs: 2, units: null }], { sent: [item("a")], now: [item("a", { packSize: 12 })] }).rows[0];
    expect(r).toMatchObject({ packChanged: true, selected: false, sentSize: 10, size: 12 });
    // 낱개로만 적었으면 상관없다
    expect(run([{ itemId: "a", packs: null, units: 2 }], { sent: [item("a")], now: [item("a", { packSize: 12 })] }).rows[0].packChanged).toBe(false);
  });
  it("지금 안 세거나 단위가 바뀐 품목은 이름만", () => {
    expect(run([{ itemId: "a", packs: 1, units: null }], { sent: [item("a")], now: [item("a", { active: false })] })).toMatchObject({ rows: [], unknown: ["가짜a"] });
    expect(run([{ itemId: "a", packs: 1, units: null }], { sent: [item("a")], now: [item("a", { baseUnit: "g" })] }).unknown).toEqual(["가짜a"]);
  });
});

describe("장부에 넣기", () => {
  it("고른 줄만 바꾸고 나머지·메모는 그대로", () => {
    const c = { ...count([{ itemId: "a", packs: 1, units: 2 }, { itemId: "b", packs: 3, units: null }]), note: "메모" };
    const n = applyPicks(c, { month: "2026-12", countedOn: "x" }, [{ itemId: "a", packs: null, units: 5 }])!;
    expect(n.lines).toEqual([{ itemId: "b", packs: 3, units: null }, { itemId: "a", packs: null, units: 5 }]);
    expect(n.note).toBe("메모");
  });
});

describe("못 보낸 줄", () => {
  it("같은 품목은 마지막 값만, 보내는 사이 고치면 새 값이 남는다", () => {
    let q = enqueue({}, { itemId: "a", packs: 1, units: null });
    const sent = q.a;
    q = enqueue(q, { itemId: "a", packs: 2, units: null });
    q = settle(q, sent);
    expect(q.a.packs).toBe(2);
    expect(overlay([{ itemId: "a", packs: 9, units: null }], q).a.packs).toBe(2);
    expect(settle(q, q.a)).toEqual({});
  });
});
