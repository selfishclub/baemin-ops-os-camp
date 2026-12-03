import type { ShareEntry } from "./stockShare";

// 아직 못 보낸 줄 — 폰에 두었다가 다시 보낸다. 같은 품목은 마지막 값 하나만 남는다.
//  보내는 사이 값을 또 고치면 seq 가 달라져서, 먼저 간 것이 성공해도 새 값은 지워지지 않는다.
export interface Pending extends ShareEntry {
  seq: number;
}
export type Queue = Record<string, Pending>;

export function enqueue(q: Queue, e: ShareEntry): Queue {
  const seq = Math.max(0, ...Object.values(q).map((p) => p.seq)) + 1;
  // 시계를 섞어 "비었다가 다시 1번"이 먼저 간 1번과 겹치지 않게 한다
  return { ...q, [e.itemId]: { ...e, seq: Math.max(seq, Date.now()) } };
}
export function settle(q: Queue, sent: Pending): Queue {
  if (q[sent.itemId]?.seq !== sent.seq) return q;
  const { [sent.itemId]: _done, ...rest } = q;
  return rest;
}
/** 서버에서 받은 수량 위에 아직 못 보낸 것을 얹는다 */
export function overlay(entries: ShareEntry[], q: Queue): Record<string, ShareEntry> {
  return { ...Object.fromEntries(entries.map((e) => [e.itemId, e])), ...q };
}

const KEY = "sootdak-stock-queue-";
export function loadQueue(month: string): Queue {
  try {
    return JSON.parse(window.localStorage.getItem(KEY + month) ?? "{}") as Queue;
  } catch {
    return {};
  }
}
/** 폰 저장칸이 막혀 있으면 false */
export function storeQueue(month: string, q: Queue): boolean {
  try {
    if (Object.keys(q).length) window.localStorage.setItem(KEY + month, JSON.stringify(q));
    else window.localStorage.removeItem(KEY + month);
    return true;
  } catch {
    return false;
  }
}
