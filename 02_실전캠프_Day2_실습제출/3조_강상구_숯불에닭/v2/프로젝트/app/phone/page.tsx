"use client";

import { useEffect, useState } from "react";
import LoginScreen from "@/components/LoginScreen";
import { syncNow, useSyncStatus } from "@/components/SnapshotSync";
import { useSession } from "@/components/useSession";
import { Notice } from "@/components/ui";
import { diffSummary, snapshotSyncEnabled, summarize, type LedgerSummary } from "@/lib/snapshot";
import { remoteInfo } from "@/lib/snapshotRemote";
import { storageMode } from "@/lib/storage";
import { inspectLocal } from "@/lib/storage/local";
import { signOut } from "@/lib/supabase/client";

// 📱 폰 보기 — 개인용 버전 (lib/snapshot.ts)
//  PC: 로그인 → 장부가 바뀔 때마다 사본 자동 올리기. 지금 올리기 · PC와 사본이 같은지 대조.
//  폰: 받은 사본의 시각·건수·월별 합계 (PC 화면의 같은 표와 견주면 된다) · 로그아웃.

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

function SummaryTable({ s }: { s: LedgerSummary }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-stone-600">
        거래 {s.counts.transactions ?? 0}건 · 일별 매출 {s.counts.dailySales ?? 0}줄 · 근무 {s.counts.shifts ?? 0}줄 · 설정 {s.counts.settings ?? 0}개
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs tabular-nums">
          <thead className="text-stone-500">
            <tr>
              <th className="py-1 text-left">달</th>
              <th>거래</th>
              <th>나간 돈</th>
              <th>들어온 돈</th>
              <th>일별 매출</th>
            </tr>
          </thead>
          <tbody>
            {s.months
              .slice()
              .reverse()
              .map((m) => (
                <tr key={m.month} className="border-t border-stone-100">
                  <td className="py-1 text-left">{m.month}</td>
                  <td>{m.tx}</td>
                  <td>{won(m.out)}</td>
                  <td>{won(m.in)}</td>
                  <td>{won(m.sales)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function PhonePage() {
  const mode = storageMode();
  const pc = mode === "local";
  const enabled = pc ? snapshotSyncEnabled() : mode === "viewer";
  const { session, ready } = useSession(enabled);
  const status = useSyncStatus();
  const [remote, setRemote] = useState<{ updatedAt: string; summary: LedgerSummary | null } | null>(null);
  const [remoteErr, setRemoteErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled || !session) return;
    setRemoteErr("");
    remoteInfo()
      .then(setRemote)
      .catch((e) => setRemoteErr(e instanceof Error ? e.message : String(e)));
  }, [enabled, session, nonce, status?.uploadedAt]);

  if (!enabled)
    return (
      <section className="card space-y-2">
        <h2 className="font-serif text-lg font-bold">📱 폰 보기</h2>
        <p className="text-sm text-stone-600">이 장부에는 폰 보기 설정이 꺼져 있어요 (.env.local 의 NEXT_PUBLIC_SNAPSHOT_SYNC).</p>
      </section>
    );
  if (!ready) return null;
  if (!session) return <LoginScreen />;

  const local = pc ? inspectLocal() : null;
  const pcSummary = local && local.ok ? summarize(local.data) : null;
  const diffs = pcSummary && remote?.summary ? diffSummary(pcSummary, remote.summary) : null;

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <h2 className="font-serif text-lg font-bold">📱 폰 보기 {pc ? "— PC에서 올리기" : "— 받은 사본"}</h2>
        <p className="text-sm text-stone-600">
          {pc
            ? "이 PC 장부가 저장될 때마다 30초 뒤 개인 인터넷 창고로 사본이 올라가요. 폰은 그 사본을 보기만 해요."
            : "PC 장부에서 올린 사본이에요. 입력·수정은 PC에서 하고, 폰에서는 보기만 해요."}
        </p>
        <p className="text-sm">
          올라가 있는 사본: <b>{when(remote?.updatedAt)}</b> 기준 · 로그인 {session.user?.email}
        </p>
        {remoteErr && <Notice tone="error">{remoteErr}</Notice>}
        {pc && status && <Notice tone={status.ok ? "ok" : "error"}>{`${when(status.at)} ${status.message}`}</Notice>}
        {pc && diffs && (
          <Notice tone={diffs.length ? "warn" : "ok"}>
            {diffs.length ? `PC와 사본이 달라요 (곧 다시 올라가요): ${diffs.slice(0, 4).join(", ")}` : "PC 장부와 사본의 건수·월별 합계가 모두 같아요."}
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          {pc && (
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void syncNow().finally(() => {
                  setBusy(false);
                  setNonce((n) => n + 1);
                });
              }}
            >
              {busy ? "올리는 중…" : "지금 올리기"}
            </button>
          )}
          <button className="btn-ghost" onClick={() => (pc ? setNonce((n) => n + 1) : window.location.reload())}>
            새로 보기
          </button>
          <button className="btn-ghost" onClick={() => void signOut()}>
            로그아웃
          </button>
        </div>
      </section>

      {pc && pcSummary && (
        <section className="card space-y-2">
          <h3 className="font-bold">이 PC 장부</h3>
          <SummaryTable s={pcSummary} />
        </section>
      )}
      {remote?.summary && (
        <section className="card space-y-2">
          <h3 className="font-bold">인터넷에 올라간 사본</h3>
          <SummaryTable s={remote.summary} />
        </section>
      )}
    </div>
  );
}
