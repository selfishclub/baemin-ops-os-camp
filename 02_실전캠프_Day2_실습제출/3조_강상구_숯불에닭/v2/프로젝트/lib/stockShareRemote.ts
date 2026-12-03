import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ShareEntry, ShareItem } from "./stockShare";
import { getSupabase } from "./supabase/client";

// 직원용 재고조사의 저장소 호출 (supabase/schema_stock.sql)
//  직원: 로그인 세션을 안 쓰는 따로 만든 연결. 사장님: 폰 보기와 같은 로그인 연결.

export type StaffState = "ok" | "wrong" | "locked" | "unset" | "none" | "closed" | "invalid";
export const STATE_TEXT: Record<StaffState, string> = {
  ok: "",
  wrong: "비밀번호가 맞지 않아요.",
  locked: "비밀번호를 여러 번 틀려서 잠겼어요. 10분 뒤에 다시 해 주세요.",
  unset: "아직 비밀번호가 정해지지 않았어요. 사장님께 말씀해 주세요.",
  none: "지금 셀 재고조사가 없어요. 사장님께 말씀해 주세요.",
  closed: "이 달 재고조사는 마감됐어요. 사장님께 말씀해 주세요.",
  invalid: "저장할 수 없는 값이에요. 새로 열어 다시 적어 주세요.",
};

export interface StaffSheet {
  month: string;
  items: ShareItem[];
  status: "open" | "done";
  entries: ShareEntry[];
}

let anon: SupabaseClient | null = null;
function staffClient(): SupabaseClient {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) throw new Error("재고조사 설정이 없는 주소예요.");
  if (!anon)
    anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "stock-staff" },
    });
  return anon;
}

async function rpc<T extends { state: StaffState }>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await staffClient().rpc(fn, args).abortSignal(AbortSignal.timeout(15_000));
  if (error) throw new Error("인터넷 연결이 안 돼요. 적은 것은 폰에 남아 있어요.");
  return data as T;
}
export const staffOpen = (pw: string) => rpc<{ state: StaffState } & Partial<StaffSheet>>("stock_open", { pw });
export const staffSave = (pw: string, month: string, e: ShareEntry, who: string) =>
  rpc<{ state: StaffState }>("stock_save", { pw, p_month: month, p_item: e.itemId, p_packs: e.packs, p_units: e.units, who });
export const staffDone = (pw: string, month: string, who: string) => rpc<{ state: StaffState }>("stock_done", { pw, p_month: month, who });

// ── 사장님 ───────────────────────────────────────────────────────
export interface OwnerSheet {
  month: string;
  items: ShareItem[];
  status: "open" | "done" | "closed";
  sentAt: string;
  doneBy: string | null;
  doneAt: string | null;
  entries: ShareEntry[];
}

function fail(error: { message: string; code?: string }): never {
  const m = error.message.toLowerCase();
  if (m.includes("password length")) throw new Error("비밀번호는 8자 이상 64자 이하로 정해 주세요.");
  if (m.includes("sheet closed")) throw new Error("마감한 달이에요. 다시 열고 보내 주세요.");
  if (["42P01", "PGRST202", "PGRST205"].includes(error.code ?? "")) throw new Error("인터넷 저장소에 재고조사 표가 아직 없어요 (supabase/schema_stock.sql).");
  if (error.code === "42501" || m.includes("jwt")) throw new Error("로그인이 풀렸거나 허락한 이메일이 아니에요. 폰 보기 화면에서 다시 로그인해 주세요.");
  if (m.includes("fetch") || m.includes("network")) throw new Error("인터넷 연결이 안 돼요.");
  throw new Error(`인터넷 저장소 오류: ${error.message}`);
}

async function ownerRpc(fn: string, args: Record<string, unknown>): Promise<void> {
  const { error } = await getSupabase().rpc(fn, args);
  if (error) fail(error);
}
export const ownerSetPassword = (pw: string) => ownerRpc("stock_set_password", { pw });
export const ownerSend = (month: string, items: ShareItem[]) => ownerRpc("stock_send", { p_month: month, p_items: items });
export const ownerSetStatus = (month: string, status: "open" | "closed") => ownerRpc("stock_set_status", { p_month: month, p_status: status });

export async function ownerLoad(month: string): Promise<OwnerSheet | null> {
  const sb = getSupabase();
  const s = await sb.from("stock_sheet").select("*").eq("month", month).maybeSingle();
  if (s.error) fail(s.error);
  if (!s.data) return null;
  const e = await sb.from("stock_entry").select("item_id, packs, units, counted_by").eq("month", month);
  if (e.error) fail(e.error);
  return {
    month, items: s.data.items, status: s.data.status, sentAt: s.data.sent_at, doneBy: s.data.done_by, doneAt: s.data.done_at,
    entries: (e.data ?? []).map((r) => ({ itemId: r.item_id, packs: r.packs, units: r.units, countedBy: r.counted_by })),
  };
}
