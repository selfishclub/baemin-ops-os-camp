import { getSupabase } from "./supabase/client";
import { pack, SNAPSHOT_ID, SNAPSHOT_TABLE, summarize, unpack, type LedgerSummary } from "./snapshot";
import type { LocalData } from "./storage/local";

// 폰 보기용 사본을 개인 Supabase 에 올리고 받는다 (lib/snapshot.ts 설명 참고).
//  anon 공개 열쇠 + 로그인한 허락 계정만. 표 잠금은 supabase/schema_snapshot.sql

export interface RemoteSnapshot {
  text: string;
  updatedAt: string;
  summary: LedgerSummary | null;
}

function friendly(message: string, code?: string): string {
  const m = message.toLowerCase();
  if (code === "42501" || m.includes("row-level security") || m.includes("permission")) return "이 계정은 장부를 볼 수 있는 명단에 없어요. 장부 만든 사람에게 이메일을 알려 주세요.";
  if (m.includes("jwt")) return "로그인이 풀렸어요. 다시 로그인해 주세요.";
  if (code === "42P01" || m.includes("does not exist")) return "인터넷 저장소에 사본 표가 아직 없어요 (supabase/schema_snapshot.sql).";
  if (m.includes("fetch") || m.includes("network")) return "인터넷 연결이 안 돼요.";
  return `인터넷 저장소 오류: ${message}`;
}

/** 최신 사본 받기. 아직 한 번도 안 올렸으면 null */
export async function downloadSnapshot(): Promise<RemoteSnapshot | null> {
  const { data, error } = await getSupabase().from(SNAPSHOT_TABLE).select("body, updated_at, summary").eq("id", SNAPSHOT_ID).maybeSingle();
  if (error) throw new Error(friendly(error.message, error.code));
  if (!data) return null;
  return { text: unpack(data.body as string), updatedAt: data.updated_at as string, summary: (data.summary as LedgerSummary) ?? null };
}

/** 올라가 있는 사본의 시각·요약만 (본문은 안 받는다) */
export async function remoteInfo(): Promise<{ updatedAt: string; summary: LedgerSummary | null } | null> {
  const { data, error } = await getSupabase().from(SNAPSHOT_TABLE).select("updated_at, summary").eq("id", SNAPSHOT_ID).maybeSingle();
  if (error) throw new Error(friendly(error.message, error.code));
  return data ? { updatedAt: data.updated_at as string, summary: (data.summary as LedgerSummary) ?? null } : null;
}

/**
 * PC 장부를 올린다. 실수로 빈 장부·줄어든 장부가 좋은 사본을 덮지 않게 먼저 견준다:
 *  거래가 올라가 있는 것의 절반보다 적으면 올리지 않고 이유를 던진다 (force 로만 넘길 수 있다).
 */
export async function uploadSnapshot(text: string, data: LocalData, opts: { force?: boolean } = {}): Promise<{ updatedAt: string; bytes: number }> {
  const summary = summarize(data);
  if (!opts.force) {
    const prev = await remoteInfo();
    const before = prev?.summary?.counts?.transactions ?? 0;
    const now = summary.counts.transactions ?? 0;
    if (before > 0 && now < before / 2) throw new Error(`PC 장부의 거래가 ${now}건으로, 올라가 있는 사본(${before}건)보다 크게 적어서 올리지 않았어요. 장부가 맞는지 먼저 확인해 주세요.`);
  }
  const body = pack(text);
  const updatedAt = new Date().toISOString();
  const { error } = await getSupabase()
    .from(SNAPSHOT_TABLE)
    .upsert({ id: SNAPSHOT_ID, body, raw_chars: text.length, summary, updated_at: updatedAt });
  if (error) throw new Error(friendly(error.message, error.code));
  return { updatedAt, bytes: body.length };
}
