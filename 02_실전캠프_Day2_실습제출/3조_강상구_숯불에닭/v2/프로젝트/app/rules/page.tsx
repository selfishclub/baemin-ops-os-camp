"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMonth } from "@/components/AppShell";
import { CategorySelect, ConfirmDialog, Notice } from "@/components/ui";
import { useLedger } from "@/components/useLedger";
import { useDaily } from "@/components/useDaily";
import { useSettlement } from "@/components/useSettlement";
import SettlementSection from "@/components/SettlementSection";
import { DEFAULT_CHANNELS, type Major } from "@/lib/categories";
import { monthLabel } from "@/lib/month";
import { getStore, storageMode } from "@/lib/storage";
import { exportBackup } from "@/lib/storage/backup";
import { inspectLocal, markBackupConfirmed, markBackupStarted } from "@/lib/storage/local";
import StorageUsageCard from "@/components/StorageUsageCard";
import RestoreDialog from "@/components/RestoreDialog";
import { SettingsRestoreCard } from "@/components/SettingsRestoreCard";
import PhotoBackupCard from "@/components/PhotoBackupCard";
import AutoBackupCard from "@/components/AutoBackupCard";
import { CloudImportCard } from "@/components/CloudImportCard";
import { signOut } from "@/lib/supabase/client";
import type { Rule } from "@/lib/types";
import { DEFAULT_PAY_DAYS, PAY_DAYS_KEY, parsePayDays } from "@/lib/paydays";
import { amountFor, emptyFixedCost, fixedCostGaps, FIXED_COSTS_KEY, setAmountFor, type FixedCost } from "@/lib/fixedCosts";
import PhotoStrip from "@/components/PhotoStrip";
import { deletePhotosOf, hasLockedPhotos } from "@/lib/photos";
import { num, parseNum, won, fileDate } from "@/lib/format";
import { EMPTY_PROFILE, loadStoreProfile, saveStoreProfile, searchLocations, type StoreLocation, type StoreProfile } from "@/lib/storeProfile";

export default function RulesPage() {
  const { month } = useMonth();
  const ledger = useLedger(month);
  // 정산 규칙(언제 입금되나)은 규칙 탭 맨 아래에 (사장님 요청 10/15 — 규칙은 규칙 탭에 모아 두기)
  const daily = useDaily(month);
  const settlement = useSettlement(month, ledger, daily);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const local = storageMode() === "local";
  const [payDaysText, setPayDaysText] = useState("");
  const [payDaysSaved, setPayDaysSaved] = useState<number[] | null>(null);
  useEffect(() => {
    getStore()
      .getSetting<number[]>(PAY_DAYS_KEY)
      .then((v) => {
        const days = v ?? DEFAULT_PAY_DAYS;
        setPayDaysSaved(days);
        setPayDaysText(days.join(", "));
      })
      .catch(() => setPayDaysSaved(DEFAULT_PAY_DAYS));
  }, []);
  // 내 가게 — 가게 이름과 날씨 지역. 가게마다 다른 것만 여기에 둔다
  const [profile, setProfile] = useState<StoreProfile | null>(null);
  const [storeName, setStoreName] = useState("");
  const [placeQuery, setPlaceQuery] = useState("");
  const [placeHits, setPlaceHits] = useState<StoreLocation[] | null>(null);
  const [placeBusy, setPlaceBusy] = useState(false);
  useEffect(() => {
    void loadStoreProfile().then((p) => {
      setProfile(p);
      setStoreName(p.name);
    });
  }, []);
  async function saveName() {
    const next = { ...(profile ?? EMPTY_PROFILE), name: storeName.trim() };
    await saveStoreProfile(next);
    setProfile(next);
    setNote({ tone: "ok", text: next.name ? "가게 이름을 “" + next.name + "”으로 저장했어요." : "가게 이름을 비웠어요." });
  }
  async function findPlace() {
    setPlaceBusy(true);
    setPlaceHits(null);
    try {
      const hits = await searchLocations(placeQuery);
      setPlaceHits(hits);
      if (hits.length === 0) setNote({ tone: "error", text: "그 이름으로는 못 찾았어요. 동네 이름 말고 시·군 이름으로 해 보세요 (예: 율량동 → 청주). 그래도 안 나오면 가까운 시·군을 고르면 돼요." });
    } catch (e) {
      setNote({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setPlaceBusy(false);
    }
  }
  async function pickPlace(loc: StoreLocation) {
    const next = { ...(profile ?? EMPTY_PROFILE), location: loc };
    await saveStoreProfile(next);
    setProfile(next);
    setPlaceHits(null);
    setPlaceQuery("");
    setNote({ tone: "ok", text: "날씨 지역을 “" + loc.name + "”으로 저장했어요." });
  }

  const [fixedCosts, setFixedCosts] = useState<FixedCost[]>([]);
  useEffect(() => {
    getStore()
      .getSetting<FixedCost[]>(FIXED_COSTS_KEY)
      .then((v) => setFixedCosts(v ?? []))
      .catch(() => {});
  }, []);
  async function saveFixedCosts(next: FixedCost[]) {
    const prev = fixedCosts;
    setFixedCosts(next);
    try {
      await getStore().saveSetting(FIXED_COSTS_KEY, next);
    } catch (e) {
      setFixedCosts(prev); // 저장 실패 — 화면도 되돌린다
      throw e;
    }
  }
  async function savePayDays() {
    const days = parsePayDays(payDaysText);
    await getStore().saveSetting(PAY_DAYS_KEY, days);
    setPayDaysSaved(days);
    setPayDaysText(days.join(", "));
    setNote({ tone: "ok", text: days.length ? `지급일을 매달 ${days.join("·")}일로 저장했어요. 이 날 나가는 인건비·재료비는 “지난달 비용으로”가 미리 체크돼요.` : "지급일을 비웠어요. 지난달 비용은 줄마다 직접 체크해요." });
  }

  const channelName = (id: string | null) => DEFAULT_CHANNELS.find((c) => c.id === id)?.name;

  async function saveRule() {
    if (!editing) return;
    await getStore().saveRule(editing);
    setEditing(null);
    await ledger.reload();
  }

  async function removeRule(id: string) {
    await getStore().deleteRule(id);
    await ledger.reload();
  }

  const [usageTick, setUsageTick] = useState(0);
  function downloadBackup() {
    let text: string;
    try {
      text = exportBackup();
    } catch (e) {
      setNote({ tone: "error", text: e instanceof Error ? e.message : String(e) });
      return;
    }
    const blob = new Blob([text], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sootdak-ledger-backup-${fileDate()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    // 브라우저는 파일이 실제로 저장됐는지 알려 주지 않는다. "시작했다"고만 기록하고 확인은 사장님께 맡긴다.
    markBackupStarted();
    setUsageTick((t) => t + 1);
    setNote({ tone: "ok", text: "백업 파일 내려받기를 시작했어요. 다운로드 폴더에 파일이 있는지 확인해 주세요. 실제 숫자가 들어 있으니 GitHub나 단톡방에 올리지 마세요." });
  }

  // 파일을 골라도 바로 덮어쓰지 않는다 — RestoreDialog 가 검사·미리보기·확인을 거친 뒤에만 쓴다
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  function restore(file: File) {
    setRestoreFile(file);
    if (fileRef.current) fileRef.current.value = "";
  }
  function confirmBackupSaved() {
    markBackupConfirmed();
    setUsageTick((t) => t + 1);
    setNote({ tone: "ok", text: "백업 파일이 저장된 것을 확인했다고 기록했어요." });
  }

  async function deleteMonth() {
    setConfirmDelete(false);
    await getStore().deleteMonth(month);
    setNote({ tone: "ok", text: `${monthLabel(month)} 데이터를 지웠어요.` });
    await ledger.reload();
  }

  return (
    <>
      <Link href="/guide" className="card flex items-center justify-between text-sm font-semibold text-orange-800">
        <span>📖 처음이세요? 사용법 — 어디에 무엇을 넣나</span>
        <span>→</span>
      </Link>

      <section className="card space-y-3">
        <h2 className="text-base font-bold">
          내 가게 <span className="text-xs font-normal text-stone-500">처음 한 번 — 가게 이름과 날씨 지역</span>
        </h2>
        <div className="space-y-1.5">
          <p className="text-xs text-stone-600">
            <b>가게 이름</b> — 화면 맨 위와 세무사용 엑셀 파일 이름에 들어가요. 비워 둬도 장부는 다 돌아가요.
          </p>
          <div className="flex items-center gap-2">
            <input aria-label="가게 이름" className="field flex-1" placeholder="예: 가나분식 역전점" value={storeName} onChange={(e) => setStoreName(e.target.value)} />
            <button className="btn-primary shrink-0 px-3 py-1.5 text-xs" disabled={profile === null || storeName.trim() === profile.name} onClick={saveName}>
              저장
            </button>
          </div>
        </div>
        <div className="space-y-1.5 border-t border-stone-200 pt-3">
          <p className="text-xs text-stone-600">
            <b>날씨 지역</b> — 날씨 × 매출을 보려면 우리 동네를 골라 주세요. 지역 이름을 치면 찾아 줘요.
          </p>
          <p className="text-sm">
            지금: <b>{profile?.location ? profile.location.name : "아직 안 정했어요"}</b>
          </p>
          <div className="flex items-center gap-2">
            <input
              aria-label="지역 찾기"
              className="field flex-1"
              placeholder="예: 청주, 수원, 제주"
              value={placeQuery}
              onChange={(e) => setPlaceQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && placeQuery.trim() && void findPlace()}
            />
            <button className="btn-ghost shrink-0 px-3 py-1.5 text-xs" disabled={placeBusy || !placeQuery.trim()} onClick={findPlace}>
              {placeBusy ? "찾는 중…" : "찾기"}
            </button>
          </div>
          {placeHits && placeHits.length > 0 && (
            <ul className="space-y-1">
              {placeHits.map((h) => (
                <li key={h.latitude + "," + h.longitude}>
                  <button className="btn-ghost w-full px-3 py-2 text-left text-sm" onClick={() => pickPlace(h)}>
                    {h.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="card space-y-2">
        <h2 className="text-base font-bold">
          지급일 설정 <span className="text-xs font-normal text-stone-500">처음 한 번 — 가게마다 달라요</span>
        </h2>
        <p className="text-xs text-stone-600">
          급여·거래처 대금을 <b>다음 달에 몰아서 내는 날</b>이 있으면 적어 두세요(예: 10 또는 10, 25). 그날 통장에서 나간 <b>노무관리비·매출원가</b>는 “지난달 비용으로”가 미리 체크돼서 지난달 손익에 들어가요. 그날 내지 않는 가게는 비워 두면 돼요.
        </p>
        <div className="flex items-center gap-2">
          <span className="text-sm">매달</span>
          <input aria-label="지급일" className="field w-32" inputMode="numeric" placeholder="10, 25" value={payDaysText} onChange={(e) => setPayDaysText(e.target.value)} />
          <span className="text-sm">일</span>
          <button className="btn-primary px-3 py-1.5 text-xs" disabled={payDaysSaved === null || payDaysText === payDaysSaved.join(", ")} onClick={savePayDays}>
            저장
          </button>
        </div>
      </section>

      <section className="card space-y-2">
        <h2 className="text-base font-bold">
          매달 나가는 고정비 <span className="text-xs font-normal text-stone-500">다음 달에 내는 돈 — 청구서 보고 금액만 고쳐요</span>
        </h2>
        <p className="text-xs text-stone-600">
          석쇠 대여비·가스요금처럼 <b>이 달에 쓰고 다음 달 초에 내는 돈</b>이에요. 금액을 적어 두면 통장에서 나가기 전에도 이 달 손익에 들어가고, <b>실제로 나가면 자동으로 빠져요</b>(두 번 세지 않아요).
        </p>
        <ul className="space-y-2">
          {fixedCosts.map((c, idx) => {
            const g = fixedCostGaps([c], ledger.txs, month)[0];
            const amt = amountFor(c, month);
            const before = !!c.since && month < c.since;
            return (
              <li key={c.id} className="rounded-xl bg-stone-50 p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label={`고정비 ${idx + 1} 이름`} className="field w-32" placeholder="이름 (석쇠 대여)" value={c.name} onChange={(e) => saveFixedCosts(fixedCosts.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)))} />
                  <input aria-label={`고정비 ${idx + 1} 거래처`} className="field w-28" placeholder="통장 거래처" value={c.payeeKeyword} onChange={(e) => saveFixedCosts(fixedCosts.map((x) => (x.id === c.id ? { ...x, payeeKeyword: e.target.value } : x)))} />
                  <input
                    aria-label={`고정비 ${idx + 1} ${monthLabel(month)} 금액`}
                    className="field num w-24 text-right"
                    inputMode="numeric"
                    placeholder="0"
                    disabled={before}
                    value={amt ? num(amt) : ""}
                    onChange={(e) => saveFixedCosts(fixedCosts.map((x) => (x.id === c.id ? setAmountFor(x, month, parseNum(e.target.value)) : x)))}
                  />
                  <button
                    className="btn-ghost px-2 py-1 text-xs"
                    onClick={async () => {
                      // 청구서 사진이 붙은 고정비는 지우지 않는다 (사진이 유일한 원본)
                      if (await hasLockedPhotos(c.id)) {
                        setNote({ tone: "error", text: `${c.name || "이 고정비"}에는 청구서 사진이 붙어 있어서 지우지 않았어요.` });
                        return;
                      }
                      await deletePhotosOf(c.id); // 빈 사진만 치운다
                      await saveFixedCosts(fixedCosts.filter((x) => x.id !== c.id));
                    }}
                  >
                    지우기
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-stone-600">
                  <label className="flex items-center gap-1">
                    적용 시작 월
                    <input
                      aria-label={`고정비 ${idx + 1} 적용 시작 월`}
                      type="month"
                      className={`field num w-36 py-1 ${c.since ? "" : "ring-2 ring-amber-300"}`}
                      value={c.since ?? ""}
                      onChange={(e) => saveFixedCosts(fixedCosts.map((x) => (x.id === c.id ? { ...x, since: e.target.value || undefined } : x)))}
                    />
                  </label>
                  {!c.since && <span className="text-amber-800">정해 주세요 — 안 정하면 지난 모든 달(마감한 달 포함)에도 이 금액이 채워져요</span>}
                  {before && <span>{monthLabel(month)}은 시작 전이라 채우지 않아요</span>}
                </div>
                <p className="mt-1 text-[11px] text-stone-400">금액은 위에서 고른 {monthLabel(month)} 청구서 금액이에요. 다른 달 금액은 그대로 둬요.</p>
                <div className="mt-2">
                  <CategorySelect idPrefix={c.id} major={c.major} minor={c.minor} onChange={(major, minor) => saveFixedCosts(fixedCosts.map((x) => (x.id === c.id ? { ...x, major: major as Major, minor } : x)))} />
                </div>
                <div className="mt-2">
                  <PhotoStrip ownerId={c.id} />
                </div>
                {g && (
                  <p className="mt-1 text-xs text-stone-500">
                    {monthLabel(month)}: {g.paid > 0 ? <>통장에서 {won(g.paid)} 나갔고 </> : "통장에서 아직 안 나갔어요 — "}
                    {g.gap > 0 ? <b className="text-amber-700">{won(g.gap)}을 손익에 미리 넣었어요</b> : <b className="text-emerald-700">손익은 통장 금액 그대로예요</b>}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <button className="btn-ghost w-full text-xs" onClick={() => saveFixedCosts([...fixedCosts, emptyFixedCost(month)])}>
          + 고정비 추가
        </button>
      </section>

      <section className="card space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-bold">
            분류 규칙 <span className="text-stone-400">{ledger.rules.length}</span>
          </h2>
          <span className="text-xs text-stone-500">거래처 이름에 이 글자가 있으면 → 이 항목</span>
        </div>
        <p className="text-sm text-stone-600">올리기 탭에서 "확인 필요" 줄을 고를 때마다 여기에 규칙이 쌓여요. 잘못 기억한 규칙은 고치거나 지우세요.</p>
        <ul className="divide-y divide-stone-100">
          {ledger.rules.map((r) => (
            <li key={r.id} className="py-2">
              {editing?.id === r.id ? (
                <div className="space-y-2">
                  <input aria-label="키워드" className="field" value={editing.keyword} onChange={(e) => setEditing({ ...editing, keyword: e.target.value })} />
                  <CategorySelect
                    idPrefix="규칙"
                    includeIncome={r.direction === "in"}
                    major={editing.major}
                    minor={editing.minor}
                    onChange={(m, n) => m && setEditing({ ...editing, major: m as Major, minor: n })}
                  />
                  <label className="flex items-center gap-2 text-xs text-stone-700">
                    <input type="checkbox" className="h-4 w-4 accent-orange-600" checked={!!editing.ambiguous} onChange={(e) => setEditing({ ...editing, ambiguous: e.target.checked })} />
                    매번 확인하기 (마트처럼 재료비/생활비가 섞이는 곳)
                  </label>
                  {editing.direction === "out" && (
                    <label className="flex items-center gap-2 text-xs text-stone-700">
                      <input type="checkbox" className="h-4 w-4 accent-orange-600" checked={!!editing.prev_month} onChange={(e) => setEditing({ ...editing, prev_month: e.target.checked })} />
                      지난달 비용으로 (급여·거래처 대금처럼 다음 달 10일에 내는 돈)
                    </label>
                  )}
                  <div className="flex gap-2">
                    <button className="btn-ghost flex-1" onClick={() => setEditing(null)}>
                      취소
                    </button>
                    <button className="btn-primary flex-1" disabled={!editing.keyword.trim()} onClick={saveRule}>
                      저장
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 text-sm">
                  <div>
                    <p className="font-semibold">
                      {r.keyword}
                      <span className={`ml-1.5 rounded px-1.5 py-0.5 text-[11px] font-bold ${r.direction === "in" ? "bg-sky-100 text-sky-800" : "bg-stone-100 text-stone-600"}`}>
                        {r.direction === "in" ? "입금" : "출금"}
                      </span>
                      {r.ambiguous && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-900">매번 확인</span>}
                      {r.prev_month && <span className="ml-1 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-bold text-violet-900">지난달 비용</span>}
                      {r.amount ? <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-900">{num(r.amount)}원일 때만</span> : null}
                      {r.days ? <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-900">매달 {r.days[0]}~{r.days[1]}일</span> : null}
                    </p>
                    <p className="text-xs text-stone-500">
                      {r.major} › {r.minor}
                      {r.channel && ` · ${channelName(r.channel)}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditing(r)}>
                      고치기
                    </button>
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => removeRule(r.id)}>
                      지우기
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card space-y-3">
        <h2 className="text-base font-bold">데이터 관리</h2>
        {note && <Notice tone={note.tone}>{note.text}</Notice>}
        {local ? (
          <>
            <p className="text-sm text-stone-600">
              내 PC 모드의 데이터는 <b>이 컴퓨터의 이 브라우저</b>에만 있어요. 브라우저 기록을 지우면 사라지니, 정산을 마칠 때마다 백업 파일을 저장해 두세요. (영수증 사진은 백업 파일에 들어가지 않아요)
            </p>
            <StorageUsageCard refreshKey={usageTick} />
            <PhotoBackupCard onLedgerBackup={() => setUsageTick((t) => t + 1)} />
            <AutoBackupCard />
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" onClick={downloadBackup}>
                백업 파일 저장
              </button>
              <button className="btn-ghost" onClick={() => fileRef.current?.click()}>
                백업 불러오기
              </button>
              <button className="btn-ghost text-xs" onClick={confirmBackupSaved}>
                받은 파일 확인했어요
              </button>
              <input ref={fileRef} type="file" accept=".json" aria-label="백업 파일" className="hidden" onChange={(e) => e.target.files?.[0] && restore(e.target.files[0])} />
            </div>
            <SettingsRestoreCard
              onDone={() => {
                setUsageTick((t) => t + 1);
                void ledger.reload();
              }}
            />
            {restoreFile && (
              <RestoreDialog
                file={restoreFile}
                current={inspectLocal()}
                onClose={() => setRestoreFile(null)}
                onRestored={async () => {
                  setRestoreFile(null);
                  setUsageTick((t) => t + 1);
                  setNote({ tone: "ok", text: "백업을 불러왔어요." });
                  await ledger.reload();
                }}
              />
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-stone-600">
              인터넷 모드예요. 자료는 <b>로그인한 이메일(가게)의 인터넷 저장소</b>에 저장되고, 같은 이메일로 로그인한 폰·PC 어디서나 똑같이 보여요. 다른 가게 자료는 서로 보이지 않아요.
            </p>
            <CloudImportCard onDone={() => void ledger.reload()} />
            <button className="btn-ghost" onClick={() => void signOut()}>
              로그아웃
            </button>
          </>
        )}
        <button className="btn w-full bg-red-50 text-red-700 hover:bg-red-100" onClick={() => setConfirmDelete(true)}>
          {monthLabel(month)} 데이터 지우기
        </button>
      </section>

      <SettlementSection month={month} ledger={ledger} daily={daily} settlement={settlement} show="rules" />

      {confirmDelete && (
        <ConfirmDialog title={`${monthLabel(month)} 데이터를 지울까요?`} confirmLabel="지우기" cancelLabel="취소" danger onConfirm={deleteMonth} onCancel={() => setConfirmDelete(false)}>
          <p>이 달의 거래 줄, 실매출 입력, 마감 기록, 올린 파일 기록이 모두 지워져요. 되돌릴 수 없어요. (분류 규칙은 남아요)</p>
        </ConfirmDialog>
      )}
    </>
  );
}
