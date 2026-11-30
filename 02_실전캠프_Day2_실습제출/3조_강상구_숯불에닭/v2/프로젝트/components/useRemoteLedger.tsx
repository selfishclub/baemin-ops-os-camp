"use client";

import { useEffect, useState, type ReactNode } from "react";
import { downloadSnapshot } from "@/lib/snapshotRemote";
import { loadRemoteLedger } from "@/lib/storage/local";

// 폰 보기 모드: 로그인한 뒤 PC 장부 사본을 받아 화면들이 읽을 수 있게 한다.
//  받기 전·실패하면 장부 화면 대신 안내(view)를 보여 준다 — 빈 장부를 진짜처럼 보여 주지 않으려고.
//  앱으로 돌아올 때(화면이 다시 보일 때) 5분이 지났으면 새로 받는다.

type State = "idle" | "loading" | "ready" | "empty" | "error";
const REFRESH_MS = 5 * 60_000;

export function useRemoteLedger(enabled: boolean): { state: State; updatedAt: string | null; view: ReactNode; reload: () => void } {
  const [state, setState] = useState<State>("idle");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let fetchedAt = 0;
    const load = (first: boolean) => {
      if (first) setState("loading");
      void downloadSnapshot()
        .then((snap) => {
          if (!alive) return;
          fetchedAt = Date.now();
          if (!snap) return setState("empty");
          loadRemoteLedger(snap.text);
          setUpdatedAt(snap.updatedAt);
          setState("ready");
        })
        .catch((e) => {
          if (!alive) return;
          setError(e instanceof Error ? e.message : String(e));
          if (first) setState("error"); // 이미 보고 있던 사본은 그대로 둔다
        });
    };
    load(true);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - fetchedAt > REFRESH_MS) load(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, nonce]);

  const reload = () => setNonce((n) => n + 1);
  const view =
    state === "error" ? (
      <section className="card space-y-3">
        <p className="font-bold text-red-700">장부 사본을 받지 못했어요</p>
        <p className="text-sm">{error}</p>
        <button className="btn-primary" onClick={reload}>
          다시 받기
        </button>
      </section>
    ) : state === "empty" ? (
      <section className="card space-y-2">
        <p className="font-bold">아직 올라온 장부가 없어요</p>
        <p className="text-sm text-stone-600">PC 장부를 켜고 「📱 폰 보기 설정」에서 로그인하면 자동으로 올라와요.</p>
      </section>
    ) : (
      <p className="py-10 text-center text-sm text-stone-500">PC 장부 사본을 받는 중…</p>
    );
  return { state, updatedAt, view, reload };
}
