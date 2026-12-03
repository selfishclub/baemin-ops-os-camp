import { countedQuantity, isCountable, packLabel, packSizeOf, putStockLine } from "./costing/stock";
import type { BaseUnit, Item, StockCount, StockCountLine } from "./costing/types";

// 직원용 재고조사 — 계산만 (설계: docs/superpowers/specs/2026-12-03-직원-재고조사-design.md)
//  직원에게는 이름·단위·박스 크기만 간다. 단가·금액은 절대 넣지 않는다.

export interface ShareItem {
  id: string;
  name: string;
  group: string;
  unit: BaseUnit;
  packSize: number | null;
  packName: string;
}
export interface ShareEntry {
  itemId: string;
  packs: number | null;
  units: number | null;
  countedBy?: string;
}

export const GROUPS: { key: Item["category"]; label: string }[] = [
  { key: "meat", label: "고기" },
  { key: "produce", label: "채소" },
  { key: "sauce", label: "소스" },
  { key: "drink", label: "음료·주류" },
  { key: "packaging", label: "포장" },
  { key: "etc", label: "기타" },
];

/** 직원에게 보낼 품목표. 칸을 하나하나 골라 담는다 — {...item} 으로 펼치면 단가가 딸려 간다 */
export function buildSheet(items: Item[], packSizes: Map<string, number>): ShareItem[] {
  return items.filter(isCountable).map((i) => ({
    id: i.id,
    name: i.name,
    group: GROUPS.find((g) => g.key === i.category)?.label ?? "기타",
    unit: i.baseUnit,
    packSize: packSizeOf(i, packSizes),
    packName: packLabel(i),
  }));
}

/** 입력 칸 글자 → 수량. 빈칸은 null(안 셌다), 이상한 글자는 "bad" */
export function parseCount(s: string): number | null | "bad" {
  const t = s.trim();
  if (!t) return null;
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return "bad";
  const n = Number(t);
  return n <= 99_999 ? n : "bad";
}

export interface CompareRow {
  itemId: string;
  name: string;
  unit: BaseUnit;
  packName: string;
  sentSize: number | null; // 직원이 셀 때의 1박스
  size: number | null; // 지금 장부의 1박스
  packs: number | null;
  units: number | null;
  countedBy: string;
  staffQty: number;
  currentQty: number | null;
  prevQty: number | null;
  packChanged: boolean;
  flag: "zero" | "big" | "small" | null; // 지난달과 크게 다름
  selected: boolean; // 처음부터 골라 둘까
}

/** 직원이 센 것과 장부를 견준다. 장부와 같은 줄은 빼고, 지금 장부에서 안 세는 품목은 이름만 따로 */
export function compareStaff(i: {
  items: Item[];
  sheet: ShareItem[];
  entries: ShareEntry[];
  current: StockCount | null;
  prev: StockCount | null;
  packSizes: Map<string, number>;
}): { rows: CompareRow[]; same: number; unknown: string[] } {
  const byId = new Map(i.items.filter(isCountable).map((x) => [x.id, x]));
  const entry = new Map(i.entries.map((e) => [e.itemId, e]));
  const qtyIn = (c: StockCount | null, id: string, size: number | null) => {
    const l = c?.lines.find((x) => x.itemId === id);
    return l ? countedQuantity(l, size) : null;
  };
  const rows: CompareRow[] = [];
  const unknown: string[] = [];
  let same = 0;
  for (const s of i.sheet) {
    const e = entry.get(s.id);
    if (!e) continue;
    const staffQty = countedQuantity(e, s.packSize);
    if (staffQty === null) continue;
    const it = byId.get(s.id);
    if (!it || it.baseUnit !== s.unit) {
      unknown.push(s.name);
      continue;
    }
    const size = packSizeOf(it, i.packSizes);
    const currentQty = qtyIn(i.current, s.id, size);
    const prevQty = qtyIn(i.prev, s.id, size);
    // 박스로 적었을 때만 박스 크기가 문제가 된다
    const packChanged = !!e.packs && (s.packSize ?? 1) !== (size ?? 1);
    if (currentQty === staffQty && !packChanged) {
      same += 1;
      continue;
    }
    const flag = !prevQty ? null : staffQty === 0 ? "zero" : staffQty > prevQty * 3 ? "big" : staffQty < prevQty / 3 ? "small" : null;
    rows.push({
      itemId: s.id, name: s.name, unit: s.unit, packName: s.packName, sentSize: s.packSize, size,
      packs: e.packs, units: e.units, countedBy: e.countedBy ?? "", staffQty, currentQty, prevQty, packChanged, flag,
      selected: currentQty === null && !packChanged,
    });
  }
  return { rows, same, unknown };
}

/** 고른 줄만 장부에 넣는다. 직원이 안 센 줄은 그대로 */
export function applyPicks(count: StockCount | null, base: { month: string; countedOn: string }, picks: StockCountLine[]): StockCount | null {
  return picks.reduce<StockCount | null>((c, p) => putStockLine(c, base, p.itemId, { packs: p.packs, units: p.units }), count);
}
