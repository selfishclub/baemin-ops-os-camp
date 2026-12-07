"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMonth } from "@/components/AppShell";
import { MoneyInput, Notice } from "@/components/ui";
import { useLedger } from "@/components/useLedger";
import { useMonthPnl } from "@/components/useMonthPnl";
import PurchaseSection from "@/components/PurchaseSection";
import { PriceTrendCard } from "@/components/PriceTrendCard";
import { PriceSimCard } from "@/components/PriceSimCard";
import { newId } from "@/lib/classify";
import { buildCostRateReport, recipeUnitCost } from "@/lib/costing/costRate";
import { PURCHASES_KEY_PREFIX, costFromPurchases, type Purchase } from "@/lib/costing/purchases";
import { defaultFeeRatePct } from "@/lib/costing/priceSim";
import { mergePosReports, parsePosAbcGrid, PosParseError } from "@/lib/costing/okpos";
import sample from "@/lib/costing/sample.json";
import StockCountSection from "@/components/StockCountSection";
import { guessPackSizes, stockAdjustedCost, valueStock } from "@/lib/costing/stock";
import { ITEMS_KEY, MENUS_KEY, POS_KEY_PREFIX, RECIPES_KEY, STOCK_KEY_PREFIX, type BaseUnit, type Item, type Menu, type PosSalesReport, type Recipe, type StockCount } from "@/lib/costing/types";
import { num, pctText, signed, won, parseNum, fileDate } from "@/lib/format";
import { monthLabel, prevMonth } from "@/lib/month";
import { getStore } from "@/lib/storage";

const SAMPLE_POS = "/sample/가짜_상품ABC분석_2026-09.xlsx";
const UNITS: BaseUnit[] = ["g", "kg", "ml", "L", "ea"];

export default function CostingPage() {
  const { month, setMonth } = useMonth();
  const ledger = useLedger(month);
  const [items, setItems] = useState<Item[]>([]);
  const [menus, setMenus] = useState<Menu[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [pos, setPos] = useState<PosSalesReport | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  const [stock, setStock] = useState<StockCount | null>(null);
  const [prevStock, setPrevStock] = useState<StockCount | null>(null);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [view, setView] = useState<"report" | "purchases" | "stock" | "setup">("report");
  const [help, setHelp] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function load() {
    const store = getStore();
    // 매입 영수증은 박스 환산("1박스 = 10kg")을 뽑는 데 쓴다 — 석 달이면 넉넉하다
    const back = [month, prevMonth(month), prevMonth(prevMonth(month))];
    const [i, m, r, p, s, ps] = await Promise.all([
      store.getSetting<Item[]>(ITEMS_KEY),
      store.getSetting<Menu[]>(MENUS_KEY),
      store.getSetting<Recipe[]>(RECIPES_KEY),
      store.getSetting<PosSalesReport>(POS_KEY_PREFIX + month),
      store.getSetting<StockCount>(STOCK_KEY_PREFIX + month),
      store.getSetting<StockCount>(STOCK_KEY_PREFIX + prevMonth(month)),
    ]);
    const purs = await Promise.all(back.map((mm) => store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + mm)));
    setItems(i ?? []);
    setMenus(m ?? []);
    setRecipes(r ?? []);
    setPos(p ?? null);
    setStock(s ?? null);
    setPrevStock(ps ?? null);
    setPurchases(purs.flatMap((x) => x ?? []));
    setLoaded(true);
  }
  useEffect(() => {
    setLoaded(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  // 실제 재료비·총매출은 손익 탭과 같은 숫자 (2026-10-28 사장님 — 전엔 통장 출금 ÷ 부가세 포함 매출이라 손익 원가율과 달랐다):
  //  재료비 = 이 달에 받은 재료(매입 영수증, 아직 안 낸 외상 포함)·공급가·의제매입 뺀 것, 매출 = 모든 채널 공급가
  const cur = useMonthPnl(month);
  const supplyBasis = cur.pnl.vatBasis === "공급가";
  const actualCost = cur.pnl.lines.find((l) => l.label === "매출원가")?.amount ?? 0;
  const totalRevenue = cur.pnl.revenue - cur.pnl.otherIncome;
  const report = useMemo(
    () => (pos && menus.length && !cur.loading ? buildCostRateReport(pos, menus, recipes, items, actualCost, totalRevenue, supplyBasis ? 1.1 : 1) : null),
    [pos, menus, recipes, items, actualCost, totalRevenue, supplyBasis, cur.loading],
  );

  // 재고 반영 원가 — 매입 + 지난달 말 재고 − 이번 달 말 재고. 손익은 그대로 두고 여기서만 보여 준다
  const packSizes = useMemo(() => guessPackSizes(purchases), [purchases]);
  const stockValue = useMemo(() => valueStock(stock, items, packSizes), [stock, items, packSizes]);
  const prevStockValue = useMemo(() => valueStock(prevStock, items, packSizes), [prevStock, items, packSizes]);
  const stockCost = useMemo(
    () =>
      report
        ? stockAdjustedCost({
            purchased: report.actualCost,
            opening: prevStockValue?.total ?? null,
            closing: stockValue?.total ?? null,
            revenue: report.revenueAmount,
            theoretical: report.estimatedTotalCost,
          })
        : null,
    [report, prevStockValue, stockValue],
  );

  async function handleFile(file: Blob, name: string) {
    setBusy(true);
    setMessage(null);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }) as never[][];
      const parsed = parsePosAbcGrid(grid);
      // 같은 달 자료가 있으면 이어 붙이거나(다음 날 파일) 바꾼다(한 달치 파일). 겹치면 막는다
      const prev = await getStore().getSetting<PosSalesReport>(POS_KEY_PREFIX + parsed.month);
      const merged = mergePosReports(prev, parsed);
      if (merged.mode === "conflict") {
        setMessage({ tone: "error", text: merged.message });
        return;
      }
      const r = merged.report;
      await getStore().saveSetting(POS_KEY_PREFIX + r.month, r);
      const how = merged.mode === "append" ? `${parsed.periodStart}${parsed.periodEnd !== parsed.periodStart ? " ~ " + parsed.periodEnd : ""} 판매를 이어 붙였어요 → ` : "";
      const gap = merged.mode === "append" && merged.gapDays ? ` (중간에 ${merged.gapDays}일치가 비어 있어요. 그날 파일도 올려 주세요)` : "";
      setMessage({ tone: merged.mode === "append" && merged.gapDays ? "warn" : "ok", text: `${name}: ${how}${r.lines.length}개 메뉴, 매출 ${won(r.totalAmount)} (${r.periodStart} ~ ${r.periodEnd})${gap}` });
      if (parsed.month !== month) setMonth(parsed.month);
      else await load();
    } catch (e) {
      setMessage({ tone: "error", text: e instanceof PosParseError ? e.message : `파일을 읽지 못했어요. (${e instanceof Error ? e.message : e})` });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function loadSampleSetup() {
    const store = getStore();
    await store.saveSetting(ITEMS_KEY, sample.items);
    await store.saveSetting(MENUS_KEY, sample.menus);
    await store.saveSetting(RECIPES_KEY, sample.recipes);
    await load();
    setMessage({ tone: "ok", text: "가짜 품목 11개·메뉴 12개·레시피 10개를 넣었어요. (시연용 — 실제 레시피는 설정에서 직접 넣으세요)" });
  }

  if (!loaded || ledger.loading) return <p className="py-10 text-center text-sm text-stone-500">불러오는 중…</p>;

  // 서비스·할인이 많이 나간 메뉴 (레시피 있는 것·없는 것 다 본다).
  // 위에 조건부 return이 있어서 훅(useMemo)을 쓰면 안 된다 — 그냥 계산한다.
  // 가격 실험의 수수료 가정 기본값 — 이 달 정산·통장에서 어림
  const feePct = defaultFeeRatePct(ledger.sales, ledger.txs);
  const giveawayRows = report ? [...report.rows, ...report.unmapped].filter((r) => (r.giveaway ?? 0) > 0).sort((a, b) => b.giveaway! - a.giveaway!) : [];

  return (
    <>
      <section className="card space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-bold">원가율 — 레시피 기준 vs 통장 기준</h2>
          <div className="flex gap-1 text-sm">
            <button className={`rounded-lg px-3 py-1.5 ${view === "report" ? "bg-orange-100 font-bold text-orange-800" : "font-semibold text-stone-600 hover:bg-stone-100"}`} onClick={() => setView("report")}>
              결과
            </button>
            <button className={`rounded-lg px-3 py-1.5 ${view === "purchases" ? "bg-orange-100 font-bold text-orange-800" : "font-semibold text-stone-600 hover:bg-stone-100"}`} onClick={() => setView("purchases")}>
              매입 영수증
            </button>
            <button className={`rounded-lg px-3 py-1.5 ${view === "stock" ? "bg-orange-100 font-bold text-orange-800" : "font-semibold text-stone-600 hover:bg-stone-100"}`} onClick={() => setView("stock")}>
              월말 재고
            </button>
            <button className={`rounded-lg px-3 py-1.5 ${view === "setup" ? "bg-orange-100 font-bold text-orange-800" : "font-semibold text-stone-600 hover:bg-stone-100"}`} onClick={() => setView("setup")}>
              품목·레시피 설정
            </button>
          </div>
        </div>
        <button className="w-full text-left text-xs text-sky-800" onClick={() => setHelp((v) => !v)}>
          {help ? "▲" : "?"} 무엇을 넣고 무엇이 나오나
        </button>
        {help && (
          <div className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-950 ring-1 ring-sky-200">
            <ul className="list-disc space-y-0.5 pl-4">
              <li>
                <b>넣는 것 ①</b> 마감 때 오늘 탭 「오케이포스에서 바로 가져오기」를 누르면 메뉴별 판매도 같이 들어와요. 손으로 넣을 땐 포스 ASP → 매출관리 → 매출분석 → <b>상품ABC분석</b>을 한 달(1일~말일)로 받아 올리거나, 매일 그날 것만 올려도 이어 붙여져요
              </li>
              <li>
                <b>넣는 것 ②</b> (처음 한 번) 품목과 기준단가(대략값), 메뉴별 레시피(품목 + g/ml/개). “품목·레시피 설정”에서
              </li>
              <li>
                <b>나오는 것</b> 메뉴별 판매량 × 레시피 원가 = <b>이론 재료비·이론 원가율</b>. 올리기 탭의 통장 재료비(매출원가)와 나란히 놓고 차이를 보여 줘요
              </li>
              <li>
                <b>넣는 것 ③</b> (달마다 한 번) <b>월말 재고</b> — 냉장고·창고에 남은 것을 박스 + 낱개로 적으면, 매입이 아니라 실제로 쓴 재료로 원가율이 나와요. 차이가 “시세가 올랐나, 많이 버렸나, 사뒀을 뿐인가”로 갈립니다
              </li>
            </ul>
          </div>
        )}

        {view === "report" && (
          <>
            <div className="space-y-2">
              <input ref={fileRef} type="file" aria-label="포스 상품ABC분석 엑셀" accept=".xlsx,.xls" disabled={busy} className="block w-full text-sm file:mr-3 file:rounded-xl file:border-0 file:bg-orange-600 file:px-4 file:py-2.5 file:text-sm file:font-semibold file:text-white" onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0], e.target.files[0].name)} />
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" disabled={busy} onClick={async () => handleFile(await (await fetch(SAMPLE_POS)).blob(), "가짜 9월 포스 파일")}>
                  가짜 9월 포스 파일로 해 보기
                </button>
                {menus.length === 0 && (
                  <button className="btn-ghost" onClick={loadSampleSetup}>
                    가짜 품목·레시피 넣기
                  </button>
                )}
              </div>
              {message && <Notice tone={message.tone}>{message.text}</Notice>}
            </div>
            {menus.length === 0 && <Notice tone="info">품목·레시피가 아직 없어요. “품목·레시피 설정”에서 넣거나, 시연이면 “가짜 품목·레시피 넣기”를 누르세요.</Notice>}
            {!pos && <Notice tone="info">{monthLabel(month)} 포스 판매 자료가 아직 없어요. 상품ABC분석 엑셀을 올려 주세요.</Notice>}
          </>
        )}
      </section>

      {view === "report" && report && (
        <>
          <section className="grid grid-cols-3 gap-2">
            <Stat label="이론 원가율 (레시피)" value={pctText(report.theoreticalRate)} sub={`이론 재료비 ${num(report.theoreticalCost)}`} />
            <Stat label="실제 원가율 (손익과 같음)" value={pctText(report.actualRate)} sub={`재료비 ${num(report.actualCost)}`} />
            <Stat
              label="차이"
              value={report.gapRate === null ? "–" : `${report.gapRate > 0 ? "+" : ""}${report.gapRate.toFixed(1)}%p`}
              sub={`${report.gap > 0 ? "+" : ""}${num(report.gap)}원`}
              tone={report.gapRate === null ? undefined : report.gapRate > 3 ? "bad" : report.gapRate < -3 ? "good" : undefined}
            />
          </section>
          {report.offPos > 0 && (
            <Notice tone="info">
              실제 원가율은 손익 탭과 같은 숫자예요: <b>재료비 {won(report.actualCost)}</b>(이 달에 받은 재료, 아직 안 낸 외상 포함, 의제매입 뺀 공급가) ÷ <b>그 달 총매출 {won(report.revenueAmount)}</b>(부가세 뺀 공급가). 포스에 안 찍히는 매출(배달앱·손님 계좌이체·실물 현금·제로페이) <b>{won(report.offPos)}</b>도
              그 음식을 만든 재료가 들어갔으니 같이 넣습니다. 이론 원가율도 포스 매출을 부가세 뺀 금액으로 나눠서 같은 잣대로 견줘요.
            </Notice>
          )}
          {report.coverage !== null && report.coverage < 100 && (
            <Notice tone={report.coverage < 70 ? "warn" : "info"}>
              레시피가 있는 메뉴가 매출의 <b>{report.coverage}%</b>예요. 나머지({report.unmapped.length}개 메뉴, {won(report.salesAmount - report.coveredAmount)})는 같은 원가율로 어림해서 “차이”를 계산했어요. 레시피를 더 넣을수록 정확해져요.
            </Notice>
          )}
          {report.gapRate !== null && report.gapRate > 3 && (
            <Notice tone="warn">
              통장 재료비가 레시피 기준보다 <b>{report.gapRate.toFixed(1)}%p</b>({won(report.gap)}) 많아요. 원인은 셋 중 하나예요: ① 재료값이 올랐다(시세) ② 레시피보다 많이 쓰거나 버렸다(로스) ③ 이달에 산 재료가 아직 냉장고에 있다(재고). <b>③은 “월말 재고” 탭에서 재고를 세면 갈라집니다.</b>
            </Notice>
          )}

          {stockCost &&
            (stockCost.adjusted === null ? (
              <Notice tone="info">
                <b>월말 재고</b> 탭에서 냉장고·창고를 세어 두면, 매입이 아니라 <b>실제로 쓴 재료</b>로 원가율이 나와요 (매입 + 지난달 말 재고 − 이번 달 말 재고). 그래야 “이달에 많이 사뒀을 뿐”인지 “정말 많이 쓴 것”인지 갈립니다.
                {stockValue && !prevStockValue && ` 지금은 ${monthLabel(prevMonth(month))} 말 재고가 없어서 이번 달은 못 내요 — 이번 달 것을 세어 두면 다음 달부터 나와요.`}
              </Notice>
            ) : (
              <section className="card space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-bold">
                    재고 반영 원가율 <span className="text-xs font-normal text-stone-500">실제로 쓴 재료 기준</span>
                  </h2>
                  <span className="text-xs text-stone-500">
                    {monthLabel(prevMonth(month)).slice(6)} 말 {num(stockCost.opening!)} → {monthLabel(month).slice(6)} 말 {num(stockCost.closing!)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <Stat label="재고 반영 원가율" value={pctText(stockCost.rate)} sub={`쓴 재료 ${num(stockCost.adjusted)}`} />
                  <Stat
                    label="재고 늘고 줄은 것"
                    value={signed(stockCost.change!)}
                    sub={stockCost.change! > 0 ? "사서 쌓아 둔 몫" : stockCost.change! < 0 ? "쌓아 둔 걸 꺼내 쓴 몫" : "그대로"}
                  />
                  <Stat
                    label="시세·로스"
                    value={stockCost.lossRate === null ? "–" : `${stockCost.lossRate > 0 ? "+" : ""}${stockCost.lossRate.toFixed(1)}%p`}
                    sub={`${stockCost.loss! > 0 ? "+" : ""}${num(stockCost.loss!)}원`}
                    tone={stockCost.lossRate === null ? undefined : stockCost.lossRate > 3 ? "bad" : stockCost.lossRate < -3 ? "good" : undefined}
                  />
                </div>
                <p className="rounded-lg bg-stone-50 px-2 py-1.5 text-xs text-stone-600">
                  <b>쓴 재료 {won(stockCost.adjusted)}</b> = 매입 {num(stockCost.purchased)} + 지난달 말 재고 {num(stockCost.opening!)} − 이번 달 말 재고 {num(stockCost.closing!)}. 여기서 레시피 이론 사용량 {num(stockCost.theoretical)}을 빼면 재고가 아닌 차이(시세가 올랐거나 레시피보다 많이 쓴 몫)만 남아요.
                  {" "}손익 탭의 매출원가는 세무사 장부와 같게 <b>매입 기준 {num(stockCost.purchased)}</b> 그대로예요.
                </p>
              </section>
            ))}

          {report.pricedMenus > 0 && (
            <section className="card">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h2 className="text-base font-bold">서비스·할인으로 나간 몫</h2>
                <span className="text-xs text-stone-500">제값 넣은 메뉴 {report.pricedMenus}개</span>
              </div>
              <p className="num text-2xl font-extrabold text-stone-900">{won(report.giveaway)}</p>
              <p className="mt-1 text-sm text-stone-600">
                제값대로 다 팔았다면 {won(report.giveawayFull)}인데 실제로는 {won(report.giveawayFull - report.giveaway)}을 받았어요 — <b>{pctText(report.giveawayRate)}</b>가 서비스·할인으로 나갔어요.
              </p>
              {giveawayRows.length > 0 && (
                <ul className="mt-2 divide-y divide-stone-100">
                  {giveawayRows.slice(0, 8).map((r) => (
                    <li key={r.code} className="grid grid-cols-[minmax(0,1fr)_5rem_5.5rem] items-baseline gap-x-2 py-1.5">
                      <span className="truncate text-sm font-semibold text-stone-800">{r.name}</span>
                      <span className="num text-right text-sm font-bold">{num(r.giveaway!)}</span>
                      <span className="whitespace-nowrap text-right text-[11px] text-stone-500">
                        {r.quantity}개 중 {r.giveawayQty}개분
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 rounded-lg bg-stone-50 px-2 py-1.5 text-xs text-stone-600">
                서비스로 준 것과 깎아 준 것이 섞여 있어요. <b>재료비는 그대로 나가니</b> 그 메뉴 원가율이 유독 높아 보이면 이것 때문일 수 있어요. 제값은 “품목·레시피 설정”의 메뉴 줄에서 넣어요.
              </p>
            </section>
          )}

          <section className="card space-y-2">
            <h2 className="text-base font-bold">메뉴별 원가율 <span className="text-xs font-normal text-stone-500">원가율 높은 순 · {monthLabel(month)}</span></h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] text-sm">
                <thead className="text-left text-xs text-stone-500">
                  <tr>
                    <th className="py-1">메뉴</th>
                    <th className="text-right">판매량</th>
                    <th className="text-right">매출</th>
                    <th className="text-right">1개 원가</th>
                    <th className="text-right">이론 재료비</th>
                    <th className="text-right">원가율</th>
                    <th className="text-right">1개 마진</th>
                  </tr>
                </thead>
                <tbody className="num divide-y divide-stone-100">
                  {report.rows.map((r) => (
                    <tr key={r.code} className={(r.costRate ?? 0) >= 40 ? "bg-amber-50" : ""}>
                      <td className="py-1.5 font-semibold">{r.name}</td>
                      <td className="text-right">{num(r.quantity)}</td>
                      <td className="text-right">{num(r.amount)}</td>
                      <td className="text-right">{r.unitCost === null ? "–" : num(r.unitCost)}</td>
                      <td className="text-right">{num(r.theoreticalCost)}</td>
                      <td className="text-right font-bold">{pctText(r.costRate)}</td>
                      <td className="text-right">{r.marginPerUnit === null ? "–" : num(r.marginPerUnit)}</td>
                    </tr>
                  ))}
                  {report.unmapped.map((r) => (
                    <tr key={r.code} className="text-stone-400">
                      <td className="py-1.5">
                        {r.name} <span className="rounded bg-stone-100 px-1 text-[11px]">레시피 없음</span>
                      </td>
                      <td className="text-right">{num(r.quantity)}</td>
                      <td className="text-right">{num(r.amount)}</td>
                      <td className="text-right">–</td>
                      <td className="text-right">–</td>
                      <td className="text-right">–</td>
                      <td className="text-right">–</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <PriceSimCard report={report} defaultFeePct={feePct} />

          <section className="card space-y-2">
            <h2 className="text-base font-bold">품목별 이론 사용량 <span className="text-xs font-normal text-stone-500">이만큼 나갔어야 해요</span></h2>
            <ul className="num divide-y divide-stone-100 text-sm">
              {report.itemUsage.map((u) => (
                <li key={u.itemId} className="flex justify-between py-1.5">
                  <span>{u.name}</span>
                  <span>
                    {num(u.quantity)} {u.unit} · <b>{won(u.cost)}</b>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {view === "purchases" && <PurchaseSection month={month} items={items} onItemsChange={load} />}
      {view === "purchases" && <PriceTrendCard month={month} items={items} />}
      {view === "stock" && <StockCountSection month={month} items={items} onItemsChange={load} />}
      {view === "setup" && <Setup items={items} menus={menus} recipes={recipes} packSizes={packSizes} onChange={load} />}
    </>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "good" | "bad" }) {
  return (
    <div className={`card ${tone === "bad" ? "ring-red-300" : tone === "good" ? "ring-emerald-300" : ""}`}>
      <p className="text-xs font-semibold text-stone-500">{label}</p>
      <p className={`num mt-1 text-xl font-extrabold ${tone === "bad" ? "text-red-600" : tone === "good" ? "text-emerald-700" : ""}`}>{value}</p>
      <p className="num mt-0.5 text-xs text-stone-500">{sub}</p>
    </div>
  );
}

// 품목·메뉴·레시피 설정. 실제 레시피와 단가는 내 PC 모드에서만 넣는다.
function Setup({ items, menus, recipes, packSizes, onChange }: { items: Item[]; menus: Menu[]; recipes: Recipe[]; packSizes: Map<string, number>; onChange: () => Promise<void> }) {
  const importRef = useRef<HTMLInputElement>(null);
  const [ioNote, setIoNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [itemName, setItemName] = useState("");
  const [itemUnit, setItemUnit] = useState<BaseUnit>("kg");
  const [itemCost, setItemCost] = useState(0);
  const [menuName, setMenuName] = useState("");
  const [menuCode, setMenuCode] = useState("");
  const [menuPrice, setMenuPrice] = useState(0);
  const [editMenu, setEditMenu] = useState<string | null>(null);
  const [line, setLine] = useState<{ itemId: string; unit: BaseUnit; quantity: number }>({ itemId: "", unit: "g", quantity: 0 });

  const store = getStore();
  const today = new Date().toISOString().slice(0, 10);

  async function addItem() {
    if (!itemName.trim()) return;
    await store.saveSetting(ITEMS_KEY, [...items, { id: `it_${newId().slice(0, 8)}`, name: itemName.trim(), baseUnit: itemUnit, standardCost: itemCost, category: "etc", active: true } as Item]);
    setItemName("");
    setItemCost(0);
    await onChange();
  }
  // 기준단가를 "그 달 평균"으로 볼지 "최근 매입가"로 볼지 바꾸고, 매입 기록이 있으면 바로 다시 계산 (최근 12달)
  async function setCostMethod(id: string, method: "latest" | "monthAvg") {
    const purchases: Purchase[] = [];
    let m = new Date().toISOString().slice(0, 7);
    for (let k = 0; k < 12; k++, m = prevMonth(m)) purchases.push(...((await store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + m)) ?? []));
    const cost = costFromPurchases(id, method, purchases);
    await store.saveSetting(ITEMS_KEY, items.map((i) => (i.id === id ? { ...i, costMethod: method, standardCost: cost ?? i.standardCost } : i)));
    await onChange();
  }
  // 매입 기록이 있는 품목의 기준단가를 모두 다시 계산 (부가세 뺀 공급가, 최근 12달) — 2026-10-26 공급가 기준으로 바꾸며 추가
  const [recalcNote, setRecalcNote] = useState<string | null>(null);
  async function recalcAll() {
    const purchases: Purchase[] = [];
    let m = new Date().toISOString().slice(0, 7);
    for (let k = 0; k < 12; k++, m = prevMonth(m)) purchases.push(...((await store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + m)) ?? []));
    const changed: string[] = [];
    const next = items.map((i) => {
      const cost = costFromPurchases(i.id, i.costMethod ?? "latest", purchases);
      if (cost === null || cost === i.standardCost) return i;
      changed.push(`${i.name} ${Math.round(i.standardCost).toLocaleString()}→${Math.round(cost).toLocaleString()}`);
      return { ...i, standardCost: cost };
    });
    if (changed.length) await store.saveSetting(ITEMS_KEY, next);
    setRecalcNote(changed.length ? `${changed.length}개 품목을 다시 계산했어요: ${changed.join(", ")}` : "바뀐 기준단가가 없어요.");
    await onChange();
  }
  // 차림표 제값. 넣어 두면 "서비스·할인으로 나간 몫"이 나온다
  async function setListPriceOf(id: string, price: number) {
    await store.saveSetting(MENUS_KEY, menus.map((m) => (m.id === id ? { ...m, listPrice: price > 0 ? price : null } : m)));
    await onChange();
  }
  // 수율 — 산 것 중 실제로 음식에 들어가는 몫(%). 뼈·껍질처럼 원래 버리는 몫을 로스와 갈라낸다
  async function setYieldOf(id: string, percent: number) {
    const y = percent > 0 && percent < 100 ? percent / 100 : undefined;
    await store.saveSetting(ITEMS_KEY, items.map((i) => (i.id === id ? { ...i, yieldRate: y } : i)));
    await onChange();
  }

  async function setItemCostOf(id: string, cost: number) {
    await store.saveSetting(ITEMS_KEY, items.map((i) => (i.id === id ? { ...i, standardCost: cost } : i)));
    await onChange();
  }
  // 월말 재고 실사에 올릴 품목과 박스 환산 (lib/costing/stock.ts)
  async function patchItem(id: string, patch: Partial<Item>) {
    await store.saveSetting(ITEMS_KEY, items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    await onChange();
  }
  async function addMenu() {
    if (!menuName.trim()) return;
    await store.saveSetting(MENUS_KEY, [...menus, { id: `m_${newId().slice(0, 8)}`, name: menuName.trim(), posCode: menuCode.trim() || null, price: menuPrice, active: true }]);
    setMenuName("");
    setMenuCode("");
    setMenuPrice(0);
    await onChange();
  }
  function exportJson() {
    const blob = new Blob([JSON.stringify({ app: "sootdak-ledger-costing", version: 1, exportedAt: new Date().toISOString(), items, menus, recipes }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `레시피_${fileDate()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setIoNote({ tone: "ok", text: "레시피 파일을 저장했어요. 가게 노하우라 GitHub·단톡방에 올리지 마세요." });
  }
  async function importJson(file: File) {
    try {
      const j = JSON.parse(await file.text()) as { app?: string; items?: Item[]; menus?: Menu[]; recipes?: Recipe[] };
      if (j.app !== "sootdak-ledger-costing" || !Array.isArray(j.items) || !Array.isArray(j.menus) || !Array.isArray(j.recipes)) throw new Error("이 도구의 레시피 파일이 아니에요.");
      // 같은 id는 덮어쓰고, 없는 것은 더한다 (기준단가는 파일 값이 0이면 기존 값을 지킨다)
      const mergedItems = [...items];
      for (const it of j.items) {
        const i = mergedItems.findIndex((x) => x.id === it.id);
        if (i >= 0) mergedItems[i] = { ...mergedItems[i], ...it, standardCost: it.standardCost || mergedItems[i].standardCost };
        else mergedItems.push(it);
      }
      const mergedMenus = [...menus];
      for (const m of j.menus) {
        const i = mergedMenus.findIndex((x) => x.id === m.id);
        if (i >= 0) mergedMenus[i] = { ...mergedMenus[i], ...m };
        else mergedMenus.push(m);
      }
      const mergedRecipes = [...recipes.filter((r) => !j.recipes!.some((x) => x.menuId === r.menuId && x.effectiveFrom === r.effectiveFrom)), ...j.recipes];
      await store.saveSetting(ITEMS_KEY, mergedItems);
      await store.saveSetting(MENUS_KEY, mergedMenus);
      await store.saveSetting(RECIPES_KEY, mergedRecipes);
      await onChange();
      const noCost = mergedItems.filter((x) => x.active && !x.standardCost).length;
      setIoNote({ tone: "ok", text: `품목 ${j.items.length}·메뉴 ${j.menus.length}·레시피 ${j.recipes.length}개를 가져왔어요.${noCost ? ` 기준단가가 비어 있는 품목 ${noCost}개는 위에서 대략값을 넣어 주세요.` : ""}` });
    } catch (e) {
      setIoNote({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  }
  function currentRecipe(menuId: string): Recipe | undefined {
    return recipes.filter((r) => r.menuId === menuId).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  }
  async function saveRecipeLines(menuId: string, lines: Recipe["lines"]) {
    // 오늘 날짜로 새 레시피 줄을 만든다 (지난달 계산은 옛 레시피로 유지)
    const others = recipes.filter((r) => !(r.menuId === menuId && r.effectiveFrom === today));
    await store.saveSetting(RECIPES_KEY, [...others, { menuId, effectiveFrom: today, lines }]);
    await onChange();
  }

  return (
    <>
      <section className="card space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">레시피 파일</h2>
          <div className="flex gap-2">
            <button className="btn-ghost" onClick={() => importRef.current?.click()}>
              가져오기 (JSON)
            </button>
            <button className="btn-ghost" onClick={exportJson} disabled={items.length === 0 && menus.length === 0}>
              내보내기
            </button>
            <input ref={importRef} type="file" accept=".json" aria-label="레시피 파일" className="hidden" onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} />
          </div>
        </div>
        <p className="text-xs text-stone-500">다른 곳에서 만든 품목·메뉴·레시피(예: 매장관리자에서 뽑은 파일)를 한 번에 가져와요. 실제 레시피 파일은 내 PC 모드에서만 쓰고 저장소에 올리지 않아요.</p>
        {ioNote && <Notice tone={ioNote.tone}>{ioNote.text}</Notice>}
      </section>

      <section className="card space-y-3">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-base font-bold">품목과 기준단가 <span className="text-xs font-normal text-stone-500">대략값이면 돼요 · 부가세 뺀 공급가</span></h2>
          <button className="btn-ghost shrink-0 px-2 py-1 text-xs" onClick={() => void recalcAll()}>
            매입 기록으로 다시 계산
          </button>
        </div>
        {recalcNote && <Notice tone="ok">{recalcNote}</Notice>}
        <ul className="divide-y divide-stone-100 text-sm">
          {items.map((i) => (
            <li key={i.id} className={`grid grid-cols-[1fr_8rem_3rem] items-center gap-2 py-1.5 ${!i.standardCost ? "bg-amber-50" : ""}`}>
              <span className="font-semibold">
                {i.name}
                {!i.standardCost && <span className="ml-1 rounded bg-amber-100 px-1 text-[11px] font-bold text-amber-800">단가 필요</span>}
              </span>
              <MoneyInput label={`${i.name} 기준단가`} value={i.standardCost} onChange={(n) => setItemCostOf(i.id, n ?? 0)} />
              <span className="text-xs text-stone-500">원/{i.baseUnit}</span>
              <label className="col-span-3 -mt-1 flex items-center gap-1 text-xs text-stone-500">
                <input type="checkbox" className="h-3.5 w-3.5 accent-orange-600" checked={i.costMethod === "monthAvg"} onChange={(e) => setCostMethod(i.id, e.target.checked ? "monthAvg" : "latest")} />
                매입 영수증으로 바꿀 때 그 달 평균으로 (여러 거래처에서 값이 다르게 들어오는 품목)
              </label>
              <label className="col-span-3 -mt-1 flex items-center gap-1 text-xs text-stone-500">
                수율
                <input
                  aria-label={`${i.name} 수율`}
                  inputMode="numeric"
                  className="field num w-14 px-1.5 py-0.5 text-right text-xs"
                  placeholder="100"
                  defaultValue={i.yieldRate ? Math.round(i.yieldRate * 100) : ""}
                  onBlur={(e) => {
                    const v = parseNum(e.target.value);
                    if (v !== Math.round((i.yieldRate ?? 1) * 100)) void setYieldOf(i.id, v);
                  }}
                />
                % — 뼈·껍질처럼 버리는 몫이 있으면 넣으세요
                {i.yieldRate ? <b className="num text-stone-700">쓰는 단가 {num(Math.round(i.standardCost / i.yieldRate))}원/{i.baseUnit}</b> : null}
              </label>
              <label className="col-span-3 -mt-1 flex flex-wrap items-center gap-1 text-xs text-stone-500">
                <input type="checkbox" className="h-3.5 w-3.5 accent-orange-600" checked={!!i.countable} onChange={(e) => void patchItem(i.id, { countable: e.target.checked })} />
                월말에 세는 품목
                {i.countable && (
                  <>
                    <span className="text-stone-400">· 1</span>
                    <input
                      aria-label={`${i.name} 박스 이름`}
                      className="field w-12 px-1.5 py-0.5 text-center text-xs"
                      placeholder="박스"
                      defaultValue={i.packName ?? ""}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (i.packName ?? "")) void patchItem(i.id, { packName: v || undefined });
                      }}
                    />
                    =
                    <input
                      aria-label={`${i.name} 박스 환산`}
                      inputMode="decimal"
                      className="field num w-14 px-1.5 py-0.5 text-right text-xs"
                      placeholder={String(packSizes.get(i.id) ?? 1)}
                      defaultValue={i.packSize ? String(i.packSize) : ""}
                      onBlur={(e) => {
                        const t = e.target.value.replace(/[^\d.]/g, "");
                        const v = t ? Number(t) : undefined;
                        if (v !== i.packSize) void patchItem(i.id, { packSize: Number.isFinite(v) && v! > 1 ? v : undefined });
                      }}
                    />
                    {i.baseUnit}
                    {!i.packSize && packSizes.has(i.id) && <span className="text-stone-400">(최근 매입에서: {String(packSizes.get(i.id)!)})</span>}
                  </>
                )}
              </label>
            </li>
          ))}
        </ul>
        <div className="grid grid-cols-[1fr_4.5rem_7rem_4rem] gap-2">
          <input aria-label="새 품목 이름" className="field" placeholder="품목 (예: 닭 원육)" value={itemName} onChange={(e) => setItemName(e.target.value)} />
          <select aria-label="새 품목 단위" className="field" value={itemUnit} onChange={(e) => setItemUnit(e.target.value as BaseUnit)}>
            {["kg", "L", "ea"].map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
          <MoneyInput label="새 품목 기준단가" value={itemCost} onChange={(n) => setItemCost(n ?? 0)} placeholder="단가" />
          <button className="btn-primary px-2" disabled={!itemName.trim()} onClick={addItem}>
            추가
          </button>
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="text-base font-bold">메뉴와 레시피 <span className="text-xs font-normal text-stone-500">포스 상품코드로 판매 자료와 맞춰요</span></h2>
        <ul className="divide-y divide-stone-100 text-sm">
          {menus.map((m) => {
            const r = currentRecipe(m.id);
            const cost = r ? recipeUnitCost(r, items).cost : null;
            return (
              <li key={m.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {m.name} <span className="num text-xs text-stone-400">{m.posCode ?? "코드 없음"}</span>
                    </p>
                    <p className="text-xs text-stone-500">
                      {r && r.lines.length ? r.lines.map((l) => `${items.find((i) => i.id === l.itemId)?.name ?? "?"} ${l.quantity}${l.unit}`).join(" · ") : <span className="text-amber-700">레시피 없음</span>}
                      {cost !== null && <span className="num"> → 1개 원가 {num(cost)}원{m.price > 0 && ` (${Math.round((cost / m.price) * 1000) / 10}%)`}</span>}
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1">
                    <label className="flex items-center gap-1 text-xs text-stone-500">
                      제값
                      <input
                        aria-label={`${m.name} 제값`}
                        inputMode="numeric"
                        className="field num w-20 px-2 py-1 text-right text-xs"
                        placeholder="–"
                        defaultValue={m.listPrice ? num(m.listPrice) : ""}
                        onBlur={(e) => {
                          const v = parseNum(e.target.value);
                          if (v !== (m.listPrice ?? 0)) void setListPriceOf(m.id, v);
                        }}
                      />
                    </label>
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditMenu(editMenu === m.id ? null : m.id)}>
                      {editMenu === m.id ? "닫기" : "레시피"}
                    </button>
                  </span>
                </div>
                {editMenu === m.id && (
                  <div className="mt-2 space-y-2 rounded-xl bg-stone-50 p-2">
                    {(r?.lines ?? []).map((l, i) => (
                      <div key={i} className="flex items-center justify-between text-xs">
                        <span>
                          {items.find((x) => x.id === l.itemId)?.name} {l.quantity}
                          {l.unit}
                        </span>
                        <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => saveRecipeLines(m.id, (r?.lines ?? []).filter((_, j) => j !== i))}>
                          지우기
                        </button>
                      </div>
                    ))}
                    <div className="grid grid-cols-[1fr_4.5rem_4rem_3.5rem] gap-2">
                      <select aria-label="레시피 품목" className="field" value={line.itemId} onChange={(e) => setLine({ ...line, itemId: e.target.value })}>
                        <option value="">품목 고르기</option>
                        {items.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.name}
                          </option>
                        ))}
                      </select>
                      <input aria-label="레시피 양" inputMode="decimal" className="field num text-right" placeholder="양" value={line.quantity || ""} onChange={(e) => setLine({ ...line, quantity: Number(e.target.value.replace(/[^\d.]/g, "")) || 0 })} />
                      <select aria-label="레시피 단위" className="field" value={line.unit} onChange={(e) => setLine({ ...line, unit: e.target.value as BaseUnit })}>
                        {UNITS.map((u) => (
                          <option key={u}>{u}</option>
                        ))}
                      </select>
                      <button
                        className="btn-primary px-2"
                        disabled={!line.itemId || line.quantity <= 0}
                        onClick={() => {
                          void saveRecipeLines(m.id, [...(r?.lines ?? []), { itemId: line.itemId, unit: line.unit, quantity: line.quantity }]);
                          setLine({ itemId: "", unit: "g", quantity: 0 });
                        }}
                      >
                        추가
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="grid grid-cols-[1fr_5.5rem_6rem_4rem] gap-2">
          <input aria-label="새 메뉴 이름" className="field" placeholder="메뉴 이름" value={menuName} onChange={(e) => setMenuName(e.target.value)} />
          <input aria-label="새 메뉴 포스 코드" className="field num" placeholder="포스코드" value={menuCode} onChange={(e) => setMenuCode(e.target.value)} />
          <MoneyInput label="새 메뉴 판매가" value={menuPrice} onChange={(n) => setMenuPrice(n ?? 0)} placeholder="판매가" />
          <button className="btn-primary px-2" disabled={!menuName.trim()} onClick={addMenu}>
            추가
          </button>
        </div>
        <p className="text-xs text-stone-500">실제 레시피·단가는 가게의 노하우예요. 시연 모드(웹)에는 가짜 값만 넣고, 실제 값은 내 PC 모드에서만 넣으세요.</p>
      </section>
    </>
  );
}
