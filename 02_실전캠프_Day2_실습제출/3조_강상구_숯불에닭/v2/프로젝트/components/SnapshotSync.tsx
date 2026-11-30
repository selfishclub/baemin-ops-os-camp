"use client";

import { useEffect, useState } from "react";
import { onLedgerChanged } from "@/lib/storage/events";
import { inspectLocal } from "@/lib/storage/local";
import { uploadSnapshot } from "@/lib/snapshotRemote";
import { useSession } from "@/components/useSession";

// PC → 폰 보기 사본 자동 올리기 (lib/snapshot.ts).
//  내 PC 모드 + NEXT_PUBLIC_SNAPSHOT_SYNC=on 일 때만 AppShell 이 띄운다. 로그인(허락 계정)이 돼 있어야 올린다.
//  장부가 저장되면 30초 기다렸다가(연달아 저장되면 마지막 것 기준) 한 번 올린다. 앱을 열 때도 한 번.

const STATUS_KEY = "sootdak-snapshot-status";
const STATUS_EVENT = "sootdak-snapshot-status";
const DELAY_MS = 30_000;

export interface SyncStatus {
  at: string; // 시도한 시각
  ok: boolean;
  message: string;
  uploadedAt?: string;
}

export function readSyncStatus(): SyncStatus | null {
  try {
    const t = window.localStorage.getItem(STATUS_KEY);
    return t ? (JSON.parse(t) as SyncStatus) : null;
  } catch {
    return null;
  }
}

function writeStatus(s: SyncStatus) {
  try {
    window.localStorage.setItem(STATUS_KEY, JSON.stringify(s));
  } catch {}
  window.dispatchEvent(new Event(STATUS_EVENT));
}

export function useSyncStatus(): SyncStatus | null {
  const [s, setS] = useState<SyncStatus | null>(null);
  useEffect(() => {
    const read = () => setS(readSyncStatus());
    read();
    window.addEventListener(STATUS_EVENT, read);
    return () => window.removeEventListener(STATUS_EVENT, read);
  }, []);
  return s;
}

let running = false;
/** 지금 올리기. 화면의 "지금 올리기" 버튼도 이걸 부른다 */
export async function syncNow(opts: { force?: boolean } = {}): Promise<SyncStatus> {
  const at = new Date().toISOString();
  if (running) return { at, ok: false, message: "이미 올리는 중이에요." };
  running = true;
  try {
    const r = inspectLocal();
    if (!r.ok) throw new Error("PC 장부를 읽을 수 없어서 올리지 않았어요.");
    // 같은 PC라도 주소(localhost / 127.0.0.1)가 다르면 브라우저 창고가 따로라 빈 장부가 보인다 — 그런 장부는 절대 올리지 않는다
    if (r.empty || r.data.transactions.length === 0) throw new Error("이 주소의 장부에 거래가 하나도 없어서 올리지 않았어요. 평소 쓰는 장부 주소(localhost:3200)에서 로그인해 주세요.");
    const text = JSON.stringify(r.data);
    const up = await uploadSnapshot(text, r.data, opts);
    const s: SyncStatus = { at, ok: true, message: `폰 사본을 올렸어요 (${Math.round(up.bytes / 1024)}KB)`, uploadedAt: up.updatedAt };
    writeStatus(s);
    return s;
  } catch (e) {
    const s: SyncStatus = { at, ok: false, message: e instanceof Error ? e.message : String(e), uploadedAt: readSyncStatus()?.uploadedAt };
    writeStatus(s);
    return s;
  } finally {
    running = false;
  }
}

export default function SnapshotSyncAgent() {
  const { session } = useSession(true);
  const signedIn = !!session;
  useEffect(() => {
    if (!signedIn) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void syncNow(), DELAY_MS);
    };
    schedule(); // 열 때 한 번
    const off = onLedgerChanged(schedule);
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [signedIn]);
  return null;
}
