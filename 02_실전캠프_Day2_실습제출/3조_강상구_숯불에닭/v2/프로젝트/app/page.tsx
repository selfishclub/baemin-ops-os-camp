"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useMonth } from "@/components/AppShell";
import { ConfirmDialog, Notice } from "@/components/ui";
import { BreakevenCard } from "@/components/BreakevenCard";
import { GasBillCard } from "@/components/GasBillCard";
import { TaxNoticeCard } from "@/components/TaxNoticeCard";
import { PayablesCard } from "@/components/PayablesCard";
import { HometaxCard } from "@/components/HometaxCard";
import { ReviewSummaryCard } from "@/components/ReviewSummaryCard";
import { WeekdayCard } from "@/components/WeekdayCard";
import { FindingsCard } from "@/components/FindingsCard";
import { RatioCard } from "@/components/RatioCard";
import { SummaryCopyCard } from "@/components/SummaryCopyCard";
import { useMonthPnl } from "@/components/useMonthPnl";
import { missingSales as findMissingSales, totalMissing, type MissingSale } from "@/lib/salesGap";
import { num, pctText, signed, won } from "@/lib/format";
import { closeMonth, isClosed, monthLabel, prevMonth, unlockMonth } from "@/lib/month";
import { closingDrift, snapshotOf } from "@/lib/closedLock";
import { compareLines, type Pnl, type PnlLine } from "@/lib/pnl";
import { getStore } from "@/lib/storage";
import { isBasic } from "@/lib/edition";
import { monthFindings, monthSources, type FindingsInput } from "@/lib/findings";
import { missingFixedCosts } from "@/lib/missingFixed";
import { dayTotals } from "@/lib/weekday";
import { PURCHASES_KEY_PREFIX, type Purchase } from "@/lib/costing/purchases";
import { findMonthWithData, ledgerIsEmpty, loadSampleData, SAMPLE_LABEL } from "@/lib/sampleData";
import { loadStoreProfile, taxFileName } from "@/lib/storeProfile";
import { buildTaxSheets } from "@/lib/taxExport";
import type { Transaction } from "@/lib/types";

export default function PnlPage() {
  const { month, setMonth } = useMonth();
  const cur = useMonthPnl(month);
  const prev = useMonthPnl(prevMonth(month)); // 지난달도 같은 잣대로 계산해서 비교한다
  const { ledger, daily, settlement, summary, pnl, purchaseCount, today } = cur;
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  // 빈 화면에 "둘러보기"를 띄울지 — 장부가 통째로 비었을 때만 (lib/sampleData.ts)
  const [canTour, setCanTour] = useState(false);
  const [touring, setTouring] = useState(false);
  // 이 달은 비었는데 다른 달에 자료가 있으면 그 달로 건너가게 (시연 주소가 딱 이렇다)
  const [elsewhere, setElsewhere] = useState<string | null>(null);
  useEffect(() => {
    void ledgerIsEmpty().then(setCanTour);
    void findMonthWithData().then((m) => setElsewhere(m && m !== month ? m : null));
  }, [month]);
  async function startTour() {
    setTouring(true);
    try {
      setMonth(await loadSampleData());
    } finally {
      setTouring(false);
    }
  }

  if (cur.loading || prev.loading) return <p className="py-10 text-center text-sm text-stone-500">불러오는 중…</p>;
  if (ledger.error) return <Notice tone="error">{ledger.error}</Notice>;

  const openDays = dayTotals(daily.sales, daily.channels).length; // 매출이 있었던 날 = 영업일
  const hasPrev = !prev.empty;
  const diff = compareLines(pnl, hasPrev ? prev.pnl : null);
  const closed = isClosed(ledger.closing);
  const drift = closingDrift(ledger.closing, pnl);
  const empty = cur.empty;
  const estimateTotal = pnl.estimates.reduce((a, e) => a + e.amount, 0); // 통장에서 아직 안 나간 몫 전체
  // 그중 금액이 정해진 몫(영수증·명세표·청구서)과 정해지지 않은 몫(근무로 센 급여, 지난달 금액을 이어 쓴 고정비)을 나눈다
  // (2026-12-07 사장님: "명세표를 줬으면 그 금액이 확정이지 왜 어림이라 표현하지?")
  const guessTotal = pnl.estimates.filter((e) => !e.confirmed).reduce((a, e) => a + e.amount, 0);
  const unpaidTotal = estimateTotal - guessTotal;
  const missingSales = pnl.revenueBasis === "실매출" ? summary.missingDays.length : 0; // 빈 날은 0원이 아니라 "미입력"
  const missingFixed = missingFixedCosts(ledger.prevTxs, ledger.txs, ledger.rules, ledger.lastBankDate, cur.fixedCosts);
  const findingsInput: FindingsInput = {
    month,
    today,
    lastBankDate: ledger.lastBankDate,
    needsReview: pnl.needsReview,
    unclassified: pnl.unclassified,
    revenueBasis: pnl.revenueBasis,
    missingDays: summary.missingDays,
    enteredDays: summary.enteredDays,
    settlements: settlement.results,
    nameOf: (id) => daily.channels.find((c) => c.id === id)?.name ?? id,
    purchaseCount,
    laborEstimated: pnl.laborEstimated,
    extra: missingFixed.length
      ? [
          {
            level: "warn",
            text: `지난달엔 나갔는데 이번 달 통장엔 없는 고정비 ${missingFixed.length}건: ${missingFixed
              .slice(0, 3)
              .map((m) => `${m.label} ${num(m.prevAmount)}원`)
              .join(", ")}${missingFixed.length > 3 ? " …" : ""} — 빠진 건 아닌지 보세요`,
            href: "/upload",
            action: "올리기 탭",
          },
        ]
      : [],
  };

  async function close() {
    setAsking(false);
    await getStore().saveClosing(closeMonth(month, ledger.closing, new Date(), snapshotOf(pnl)));
    await ledger.reload();
  }

  // 마감 풀기: 마감한 달은 잠겨서 영수증·통장 줄·근무를 못 고친다 (lib/closedLock.ts). 고친 뒤 다시 마감하면 숫자가 바뀐 기록이 남는다
  async function unlock() {
    setUnlocking(false);
    if (!ledger.closing) return;
    await getStore().saveClosing(unlockMonth(ledger.closing));
    await ledger.reload();
  }

  // 마감 전에 만든 장부라 마감 숫자가 없을 때: 마감 날짜는 그대로 두고 지금 숫자를 마감 숫자로 적는다
  async function saveSnapshot() {
    if (!ledger.closing) return;
    await getStore().saveClosing({ ...ledger.closing, snapshot: snapshotOf(pnl) });
    await ledger.reload();
  }

  // 통장엔 들어왔는데 그날 매출이 비어 있는 채널 (포스에 안 찍히는 매출을 깜빡한 것)
  const missing = findMissingSales(settlement.results, settlement.rules, daily.sales, daily.channels, month, settlement.holidays);

  if (empty) {
    return (
      <section className="card space-y-3 text-center">
        <p className="text-4xl">📥</p>
        <h2 className="text-base font-bold">{monthLabel(month)} 데이터가 아직 없어요</h2>
        {canTour ? (
          <>
            <p className="text-sm text-stone-600">
              처음이세요? <b>가짜 자료로 한 바퀴 둘러보면</b> 무엇을 보여 주는 도구인지 1분이면 알 수 있어요.
            </p>
            <button className="btn-primary w-full" disabled={touring} onClick={startTour}>
              {touring ? "넣는 중…" : `가짜 자료로 둘러보기 (${SAMPLE_LABEL})`}
            </button>
            <p className="pt-1 text-sm text-stone-600">내 통장으로 시작하려면</p>
            <Link href="/upload" className="btn-ghost">
              거래내역 올리러 가기
            </Link>
          </>
        ) : elsewhere ? (
          <>
            <p className="text-sm text-stone-600">
              이 달은 아직 비어 있어요. <b>{monthLabel(elsewhere)}</b>에 자료가 있어요.
            </p>
            <button className="btn-primary w-full" onClick={() => setMonth(elsewhere)}>
              {monthLabel(elsewhere)} 보러 가기
            </button>
            <p className="pt-1 text-sm text-stone-600">이 달 자료를 넣으려면</p>
            <Link href="/upload" className="btn-ghost">
              거래내역 올리러 가기
            </Link>
          </>
        ) : (
          <>
            <p className="text-sm text-stone-600">은행 거래내역 엑셀을 올리면 자동으로 분류해서 손익을 보여 드려요.</p>
            <Link href="/upload" className="btn-primary">
              거래내역 올리러 가기
            </Link>
          </>
        )}
      </section>
    );
  }

  return (
    <>
      <section className="grid grid-cols-2 gap-3">
        <div className={`card col-span-2 ${pnl.operatingProfit >= 0 ? "" : "ring-red-300"}`}>
          <p className="text-xs font-semibold text-stone-500">이번 달 실제로 남은 돈 (영업이익)</p>
          <p className={`num mt-1 text-3xl font-extrabold ${pnl.operatingProfit >= 0 ? "text-emerald-700" : "text-red-600"}`}>{won(pnl.operatingProfit)}</p>
          <p className="num mt-1 text-sm text-stone-600">이익률 {pctText(pnl.operatingMargin)}</p>
          {hasPrev && (
            <p className="num mt-0.5 text-xs text-stone-500">
              {monthLabel(prevMonth(month)).slice(6)} {won(prev.pnl.operatingProfit)} → {monthLabel(month).slice(6)} {won(pnl.operatingProfit)}{" "}
              <span className={diff["영업이익"]! >= 0 ? "text-emerald-700" : "text-red-600"}>({signed(diff["영업이익"] ?? 0)})</span>
            </p>
          )}
          <Formula pnl={pnl} />
          {(estimateTotal > 0 || missingSales > 0) && (
            <p className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
              {guessTotal > 0 && <span className="rounded bg-violet-100 px-1.5 py-0.5 font-bold text-violet-900">어림 {won(guessTotal)} 섞임 — 확정 아님</span>}
              {unpaidTotal > 0 && <span className="rounded bg-sky-100 px-1.5 py-0.5 font-bold text-sky-900">아직 안 낸 돈 {won(unpaidTotal)} 포함 — 명세서 금액이라 확정</span>}
              {missingSales > 0 && <span className="rounded bg-stone-100 px-1.5 py-0.5 font-bold text-stone-700">매출 미입력 {missingSales}일 — 넣으면 이익이 바뀌어요</span>}
            </p>
          )}
        </div>
        <div className="card">
          <p className="text-xs font-semibold text-stone-500">총매출{pnl.vatBasis === "공급가" && " (부가세 뺀 공급가)"}</p>
          <p className="num mt-1 text-lg font-bold">{won(pnl.revenue)}</p>
          {pnl.revenueBasis === "실매출" && (
            <p className="num mt-1 text-xs text-stone-500">
              홀 {num(pnl.hallRevenue)} · 배달 {num(pnl.deliveryRevenue)}
            </p>
          )}
        </div>
        <div className="card">
          <p className="text-xs font-semibold text-stone-500">내가 가져간 돈 (생활비)</p>
          <p className="num mt-1 text-lg font-bold">{won(pnl.ownerDraw)}</p>
          <p className="mt-1 text-xs text-stone-500">가게 비용에는 안 넣었어요</p>
          {(pnl.excluded.in > 0 || pnl.excluded.out > 0) && (
            <p className="num mt-1 text-xs text-stone-500">
              손익에서 뺀 이체(제외): 나간 돈 {num(pnl.excluded.out)} · 들어온 돈 {num(pnl.excluded.in)}
            </p>
          )}
        </div>
      </section>

      <FindingsCard sources={monthSources(findingsInput)} findings={monthFindings(findingsInput)} />

      {/* 리뷰 요약은 리뷰 수집기 자료로 채우는 기능 — 전체판(사장님 PC)에만 */}
      {!isBasic() && <ReviewSummaryCard month={month} />}

      <section className="card">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 className="text-base font-bold">{monthLabel(month)} 손익</h2>
          <span className="text-xs text-stone-500">금액 · 매출 대비 %{hasPrev && " · 지난달 대비"}</span>
        </div>
        {/* 진행 중인 달을 한 달 전체인 지난달과 견주면 늘 ▼ 로 보인다 (10/27 사장님 "임대료가 내려간 건 아니잖아") */}
        {hasPrev && month === today.slice(0, 7) && (
          <p className="mb-1 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
            이번 달은 아직 {Number(today.slice(8, 10))}일까지라 매출·재료비·인건비가 지난달(한 달 전체)보다 적게 보여요. 월말·다음 달 10일에 나갈 관리비·원천세·석쇠·가스·로열티는 청구서 금액으로 채워 두었어요 (청구서가 아직 없으면 지난달 금액으로 &quot;어림&quot;).
          </p>
        )}
        <p className="mb-1 rounded-lg bg-stone-50 px-2 py-1.5 text-xs text-stone-600">
          기준 — <b>매출·배달앱 수수료</b>: 주문이 발생한 달 · <b>비용</b>: 통장에서 돈이 나간 날. 다른 달에 결제한 비용은 지출추가 탭에서 날짜를 맞춰 넣을 수 있어요.
          {pnl.vatBasis === "공급가" && (
            <>
              {" "}
              <b>금액은 모두 부가세를 뺀 공급가</b>예요 (세무사 장부와 같은 방식). 인건비·카드수수료·세금처럼 부가세가 없는 비용과 차량유지비·접대비처럼 공제가 안 되는 비용은 그대로예요.
            </>
          )}
        </p>
        {pnl.estimates.length > 0 && (
          <details className="mb-1 rounded-lg bg-violet-50 px-2 py-1.5 text-xs text-violet-900">
            <summary className="cursor-pointer">
              통장에서 아직 안 나간 돈 <b>{won(estimateTotal)}</b>을 미리 채웠어요 —{" "}
              {unpaidTotal > 0 && (
                <>
                  명세서·청구서 금액(확정) <b>{won(unpaidTotal)}</b>
                  {guessTotal > 0 && " · "}
                </>
              )}
              {guessTotal > 0 && (
                <>
                  어림 <b>{won(guessTotal)}</b>
                </>
              )}
              . <span className="underline">자세히</span>
            </summary>
            <ul className="mt-1.5 space-y-1.5">
              {pnl.laborUnpaid > 0 && (
                <li>
                  <b>인건비 {won(pnl.laborUnpaid)}</b> (어림) — 급여가 아직 안 나가서 오늘 탭 근무(시간 × 시급)와 월 고정 인건비(월급·4대보험, 오늘 탭 “직원·채널 설정”)로 채웠어요.
                </li>
              )}
              {pnl.materialUnpaid > 0 && (
                <li>
                  <b>외상 재료비 {won(pnl.materialUnpaid)}</b> (확정 · 영수증 금액) — 매입 영수증에는 있는데 통장에서 아직 안 나간 돈이에요(주류 월말 결제, 거래처 외상, 다음 달 10일 대금). {monthLabel(month).slice(6)}에 받은 재료는 {monthLabel(month).slice(6)} 원가라서 미리 넣어 둬요.
                </li>
              )}
              {pnl.fixedUnpaid > 0 && (
                <li>
                  <b>고정비 {won(pnl.fixedUnpaid)}</b> ({pnl.estimates.filter((e) => e.kind === "fixed").map((e) => `${e.what} ${e.confirmed ? "확정" : "어림 — 이 달 청구서 금액이 없어 지난달 금액"}`).join(", ")}) — 다음 달 초에 나가는 돈이에요. 청구서가 오면 금액을{" "}
                  <Link href="/rules" className="font-bold underline">
                    규칙 탭
                  </Link>
                  에서 매달 고쳐요.
                </li>
              )}
            </ul>
          </details>
        )}
        <ul className="divide-y divide-stone-100">
          {pnl.lines.map((line) => (
            <PnlRow
              key={line.label}
              line={line}
              diff={diff[line.label] ?? null}
              open={open === line.label}
              onToggle={() => setOpen(open === line.label ? null : line.label)}
              estimated={pnl.estimates.some((e) => e.major === line.label && !e.confirmed)}
              unpaid={pnl.estimates.some((e) => e.major === line.label && e.confirmed)}
            />
          ))}
        </ul>
        {pnl.vat && <VatBox vat={pnl.vat} month={month} />}
      </section>

      <RatioCard pnl={pnl} />

      <Link href="/year" className="card flex items-center justify-between">
        <span>
          <span className="block text-sm font-bold">📅 1년 한눈에 보기</span>
          <span className="block text-xs text-stone-500">월별 매출·영업이익 막대 · 한 해 비용 구성 · 월별 표</span>
        </span>
        <span className="text-orange-700">→</span>
      </Link>

      <WeekdayCard month={month} sales={daily.sales} channels={daily.channels} />

      <BreakevenCard month={month} pnl={pnl} openDays={openDays} />

      <PayablesCard />

      <HometaxCard month={month} />

      <TaxNoticeCard />

      <GasBillCard month={month} />

      {missing.length > 0 && (
        <div className="rounded-xl bg-rose-50 p-3 text-sm">
          <p className="font-semibold text-rose-900">통장에 들어왔는데 매출에 없는 날이 {missing.length}건 있어요 ({won(totalMissing(missing))})</p>
          <ul className="mt-2 space-y-1 text-rose-900">
            {missing.map((m: MissingSale) => (
              <li key={m.channel + m.depositDate} className="num">
                · <b>{m.name}</b> {m.saleDates.length === 1 ? dayText(m.saleDates[0]) : `${dayText(m.saleDates[0])}~${dayText(m.saleDates[m.saleDates.length - 1])}`} 주문분 —
                {" "}{dayText(m.depositDate)}에 {won(m.deposit)} 들어옴
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-rose-800">
            포스에 안 찍히는 매출(손님 계좌이체·제로페이·배달앱)은 손으로 넣어야 해요. 오늘 탭에서 그날 매출을 채워 주세요.
            입금액은 수수료를 뗀 뒤라 주문금액은 이보다 조금 많아요.
          </p>
        </div>
      )}
      <section className="card space-y-2">
        {closed ? (
          <>
            <p className="text-sm font-bold text-emerald-700">✅ 마감됨 · {ledger.closing!.closedAt!.slice(0, 10)}</p>
            <p className="text-xs text-stone-500">
              🔒 마감한 달은 잠겨 있어요 — 이 달 영수증·통장 줄·매출·근무를 바꾸면 저장되지 않아요. 고칠 게 있으면 「마감 풀기」를 먼저 누르세요.
            </p>
            {ledger.closing!.snapshot ? (
              <p className="num text-xs text-stone-600">
                마감 숫자: 영업이익 {won(ledger.closing!.snapshot.operatingProfit)} ({new Date(ledger.closing!.snapshot.at).toLocaleDateString("ko-KR")} 저장)
              </p>
            ) : (
              <button className="btn-ghost w-full text-xs" onClick={saveSnapshot}>
                지금 숫자({won(pnl.operatingProfit)})를 마감 숫자로 저장
              </button>
            )}
            {drift && (
              <div role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-800 ring-1 ring-red-300">
                <p className="font-bold">
                  ⚠️ 마감 때와 숫자가 달라요 — 영업이익 {won(drift.before)} → {won(drift.after)} ({signed(drift.after - drift.before)})
                </p>
                <ul className="num mt-1 space-y-0.5">
                  {drift.lines.map((l) => (
                    <li key={l.label}>
                      · {l.label} {num(l.before)} → {num(l.after)}
                    </li>
                  ))}
                </ul>
                <p className="mt-1">자료는 잠겨 있으니 계산 방식이나 시급·고정비 같은 설정이 바뀐 거예요. 맞는 변경이면 「마감 풀기」 뒤 다시 마감하세요.</p>
              </div>
            )}
            <button className="btn-ghost w-full text-xs" onClick={() => setUnlocking(true)}>
              마감 풀기
            </button>
            {ledger.closing!.edits.length > 0 && <p className="text-xs text-stone-500">기록 {ledger.closing!.edits.length}건</p>}
            {ledger.closing!.edits.length > 0 && (
              <ul className="space-y-1 text-xs text-stone-600">
                {ledger.closing!.edits.map((e) => (
                  <li key={e.at + e.what}>
                    · {e.at.slice(0, 10)} {e.what}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-stone-600">숫자를 다 확인했으면 마감해 주세요. 마감은 사장님이 직접 눌러야 확정돼요.</p>
            <button className="btn-primary w-full" onClick={() => (pnl.needsReview > 0 ? setAsking(true) : close())}>
              이번 달 마감
            </button>
          </>
        )}
      </section>

      <SummaryCopyCard
        monthName={monthLabel(month).slice(6)}
        prevName={monthLabel(prevMonth(month)).slice(6)}
        pnl={pnl}
        prevProfit={hasPrev ? prev.pnl.operatingProfit : null}
        closed={closed}
        missingDays={missingSales}
      />

      <TaxExportCard month={month} txs={ledger.txs} needsReview={pnl.needsReview} closed={closed} />

      {unlocking && (
        <ConfirmDialog title={`${monthLabel(month)} 마감을 풀까요?`} confirmLabel="마감 풀기" danger onConfirm={unlock} onCancel={() => setUnlocking(false)}>
          <p>풀면 이 달 영수증·통장 줄·근무를 다시 고칠 수 있어요. 다 고친 뒤 꼭 다시 마감해 주세요. 마감 숫자({ledger.closing?.snapshot ? won(ledger.closing.snapshot.operatingProfit) : "없음"})와 바뀐 만큼 기록이 남아요.</p>
        </ConfirmDialog>
      )}
      {asking && (
        <ConfirmDialog title="확인이 필요한 줄이 남아 있어요" confirmLabel="그래도 마감" onConfirm={close} onCancel={() => setAsking(false)}>
          <p>
            아직 <b>{pnl.needsReview}줄</b>을 확인하지 않았어요. 분류 안 된 줄은 손익에 빠져 있어서 남은 돈이 실제보다 많아 보일 수 있어요.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

// 부가세 — 손님에게 받아 맡아 둔 돈. 영업이익에는 안 들어가고, 예정고지·확정신고 때 낸다
function VatBox({ vat, month }: { vat: NonNullable<Pnl["vat"]>; month: string }) {
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-950 ring-1 ring-sky-100">
      <p className="text-sm font-bold">
        부가세 (맡아 둔 돈) — {monthLabel(month).slice(6)} 몫 어림 <span className="num">{won(vat.due)}</span>
      </p>
      <p className="num">
        매출에 든 부가세 {num(vat.output)} − 비용에 든 부가세 {num(vat.input)}
        <span className="text-sky-700">{vat.inputSource === "홈택스" ? ` (홈택스 세금계산서 ${num(vat.input - (vat.inputCard ?? 0))} + 카드로 산 것 ${num(vat.inputCard ?? 0)})` : " (비용 ÷1.1 어림 — 홈택스 자료를 올리면 실제로 바뀌어요)"}</span> − 의제매입세액공제 {num(vat.deemed)} − 카드 매출 세액공제 {num(vat.cardCredit)} = <b>{num(vat.due)}</b>
      </p>
      <p className="text-sky-900">
        부가세는 영업이익에 안 들어가요. 예정고지(4월·10월 무렵)와 확정신고(1월·7월) 때 모아서 나가요. 다만 카드 매출 세액공제 <span className="num">{num(vat.cardCredit)}</span>원은 덜 내는 돈이라 사장님 몫이어서, 세금과공과에서 빼 영업이익에 더했어요 (카드 수수료 0.89%는 영업비에 넣었어요).
        {vat.paid > 0 && <> 이 달 통장에서 낸 부가세 <b className="num">{won(vat.paid)}</b>는 비용이 아니라서 손익에서 뺐어요.</>}
      </p>
      <p className="text-[11px] text-sky-800">
        어림이에요: 카드 매출 세액공제는 카드·현금영수증·배달앱 매출 × 1.3%(1년 한도 1,000만 원 → 한 달 83만 원까지), 의제매입세액은 면세 재료 × 8/108(연 매출 2억 원 넘는 개인 음식점)로 셌어요. 정확한 금액은 세무사님 신고서가 기준이에요.
      </p>
    </div>
  );
}

// 영업이익이 어떻게 나왔는지 금액으로 풀어 쓴 식 (해모닉에서 따옴) — 숫자를 믿고 볼 수 있게
function Formula({ pnl }: { pnl: Pnl }) {
  const costs = pnl.lines.filter((l) => l.kind === "cost" && l.amount !== 0);
  return (
    <p className="num mt-2 rounded-lg bg-stone-50 px-2 py-1.5 text-[11px] leading-5 text-stone-600">
      총매출{pnl.vatBasis === "공급가" ? "(공급가)" : ""} {num(pnl.revenue)}
      {costs.map((l) => (
        <span key={l.label}>
          {" "}
          {l.amount > 0 ? "−" : "+"} {l.label} {num(Math.abs(l.amount))}
        </span>
      ))}{" "}
      = <b className="text-stone-800">영업이익 {num(pnl.operatingProfit)}</b>
    </p>
  );
}

function PnlRow({ line, diff, open, onToggle, estimated = false, unpaid = false }: { line: PnlLine; diff: number | null; open: boolean; onToggle: () => void; estimated?: boolean; unpaid?: boolean }) {
  const strong = line.kind !== "cost";
  const canOpen = line.kind === "cost" && (line.minors?.length ?? 0) > 0;
  return (
    <li>
      <button
        className={`flex w-full items-center justify-between gap-2 py-2.5 text-left ${line.kind === "result" ? "text-emerald-800" : ""}`}
        onClick={canOpen ? onToggle : undefined}
        aria-expanded={canOpen ? open : undefined}
      >
        <span className={`text-sm ${strong ? "font-bold" : "pl-3 text-stone-700"}`}>
          {line.kind === "cost" && "− "}
          {line.label}
          {line.label === "임대료" && <span className="ml-1 rounded bg-orange-100 px-1.5 py-0.5 text-[11px] font-bold text-orange-700">월세+관리비</span>}
          {estimated && <span className="ml-1 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-bold text-violet-900">어림</span>}
          {unpaid && !estimated && <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-bold text-sky-900">안 낸 돈 포함</span>}
          {canOpen && <span className="ml-1 text-[11px] text-stone-400">{open ? "▲" : "▼"}</span>}
        </span>
        <span className="num flex flex-col items-end text-right sm:flex-row sm:items-baseline sm:gap-2">
          {/* 지난달 대비 — 폰에서는 금액 밑에, 넓은 화면에서는 금액 앞에 */}
          <span className="order-2 text-[11px] text-stone-400 sm:order-1 sm:text-xs">{diff !== null && diff !== 0 ? `지난달 ${signed(diff)}` : ""}</span>
          <span className="order-1 flex items-baseline gap-2 sm:order-2">
            <span className={`text-sm ${strong ? "font-bold" : ""}`}>{num(line.amount)}</span>
            <span className="w-12 text-xs text-stone-500">{pctText(line.pct)}</span>
          </span>
        </span>
      </button>
      {open && (
        <ul className="mb-2 space-y-1 rounded-xl bg-stone-50 px-3 py-2">
          {line.minors!.map((m) => (
            <li key={m.label} className="num flex justify-between text-xs text-stone-600">
              <span>{m.label}</span>
              <span>{num(m.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// 세무사용 엑셀 — 파일만 만든다. 보내는 건 사장님이 직접 (자동 전송 없음)
function TaxExportCard({ month, txs, needsReview, closed }: { month: string; txs: Transaction[]; needsReview: number; closed: boolean }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function download() {
    setBusy(true);
    setMsg(null);
    try {
      const store = getStore();
      const [sales, purchases, profile] = await Promise.all([store.listDailySales(month), store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + month), loadStoreProfile()]);
      const sheets = buildTaxSheets(month, txs, sales, purchases ?? []);
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      for (const sh of sheets) {
        const ws = XLSX.utils.aoa_to_sheet(sh.rows);
        ws["!cols"] = sh.rows[0].map((h, i) => ({ wch: Math.max(8, String(h).length * 2, ...sh.rows.slice(1, 200).map((r) => String(r[i] ?? "").length + 2)) }));
        XLSX.utils.book_append_sheet(wb, ws, sh.name);
      }
      const file = taxFileName(profile, month);
      XLSX.writeFile(wb, file);
      setMsg(`${file} 파일을 저장했어요 (다운로드 폴더). 세무사님께는 사장님이 직접 보내 주세요.`);
    } catch (e) {
      setMsg(`파일을 만들지 못했어요 (${e instanceof Error ? e.message : e})`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold">세무사용 엑셀</p>
          <p className="text-xs text-stone-500">{monthLabel(month)} · 거래내역 · 분류별 합계 · 매출(일별 카드·현금·배달) · 매입 영수증</p>
        </div>
        <button className="btn-ghost whitespace-nowrap text-sm" disabled={busy} onClick={() => void download()}>
          {busy ? "만드는 중…" : "엑셀 받기"}
        </button>
      </div>
      {needsReview > 0 && <Notice tone="warn">확인이 필요한 줄 {needsReview}줄이 “미분류”로 들어가요. 올리기 탭에서 먼저 분류하면 깔끔해요.</Notice>}
      {!closed && needsReview === 0 && <p className="text-xs text-stone-500">마감 전에도 받을 수 있어요. 보통은 마감한 뒤에 받아서 보내요.</p>}
      {msg && <Notice tone="ok">{msg}</Notice>}
    </section>
  );
}

// "10/02" 처럼 짧게 — 경고 카드에서 날짜를 여러 개 늘어놓을 때
function dayText(date: string): string {
  return `${date.slice(5, 7).replace(/^0/, "")}/${date.slice(8, 10)}`;
}
