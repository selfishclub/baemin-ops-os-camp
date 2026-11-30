import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
import type { LocalData } from "./storage/local";

// 폰 보기용 장부 사본 — 2026-11-30 (개인용 버전).
//  PC(내 PC 모드)가 장부가 바뀔 때마다 장부 전체를 압축해 개인 Supabase 의 ledger_snapshot 표 한 줄에 올리고,
//  폰(폰 보기 모드)은 그 한 줄을 받아 보기만 한다. 표 잠금(RLS)이 허락한 이메일만 읽고 쓰게 막는다 — supabase/schema_snapshot.sql
//  장부 모양을 그대로 옮기므로 PC와 폰의 숫자가 글자 하나까지 같다. 사진(영수증)은 옮기지 않는다.

export const SNAPSHOT_TABLE = "ledger_snapshot";
export const SNAPSHOT_ID = "main";

/** PC가 올릴지 — 개인용 PC에서 .env.local 에 NEXT_PUBLIC_SNAPSHOT_SYNC=on 과 Supabase 열쇠가 있을 때만 */
export const snapshotSyncEnabled = () =>
  process.env.NEXT_PUBLIC_SNAPSHOT_SYNC === "on" && !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// ── 압축 ─────────────────────────────────────────────────────────
// 장부 JSON(수 MB) → gzip → base64 글자. 표의 text 칸 하나에 들어간다.
export function pack(text: string): string {
  const gz = gzipSync(strToU8(text), { level: 9 });
  let bin = "";
  const STEP = 0x8000;
  for (let i = 0; i < gz.length; i += STEP) bin += String.fromCharCode(...gz.subarray(i, i + STEP));
  return btoa(bin);
}

export function unpack(b64: string): string {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return strFromU8(gunzipSync(u8));
}

// ── 대조용 요약 ───────────────────────────────────────────────────
// 옮긴 뒤 "건수·월별 합계가 같은가"를 PC와 폰에서 똑같이 계산해 견준다. 금액은 화면에만 보이고 어디에도 따로 보내지 않는다.
export interface LedgerSummary {
  counts: Record<string, number>;
  months: { month: string; tx: number; out: number; in: number; sales: number }[];
}

export function summarize(d: LocalData): LedgerSummary {
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(d)) if (Array.isArray(v)) counts[k] = v.length;
  const by = new Map<string, { tx: number; out: number; in: number; sales: number }>();
  const row = (m: string) => {
    let r = by.get(m);
    if (!r) by.set(m, (r = { tx: 0, out: 0, in: 0, sales: 0 }));
    return r;
  };
  for (const t of d.transactions) {
    const r = row(t.month);
    r.tx += 1;
    r.out += Number(t.out) || 0;
    r.in += Number(t.in) || 0;
  }
  for (const s of d.dailySales) row(s.date.slice(0, 7)).sales += Number(s.amount) || 0;
  const months = [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, r]) => ({ month, ...r }));
  return { counts, months };
}

/** 두 요약이 같은가. 다르면 다른 곳을 사람 말로 */
export function diffSummary(a: LedgerSummary, b: LedgerSummary): string[] {
  const out: string[] = [];
  const keys = new Set([...Object.keys(a.counts), ...Object.keys(b.counts)]);
  for (const k of keys) if ((a.counts[k] ?? 0) !== (b.counts[k] ?? 0)) out.push(`${k} 건수 ${a.counts[k] ?? 0} ≠ ${b.counts[k] ?? 0}`);
  const mb = new Map(b.months.map((m) => [m.month, m]));
  const ma = new Map(a.months.map((m) => [m.month, m]));
  for (const m of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(m);
    const y = mb.get(m);
    if (!x || !y) out.push(`${m} 한쪽에만 있음`);
    else if (x.tx !== y.tx || x.out !== y.out || x.in !== y.in || x.sales !== y.sales) out.push(`${m} 합계 다름`);
  }
  return out;
}
