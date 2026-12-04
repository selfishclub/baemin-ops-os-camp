import { DEFAULT_CHANNELS, type Channel } from "./categories";
import { materialUnpaidByVendor } from "./costing/materialUnpaid";
import { PAYABLES_KEY, type PayablesSetting } from "./payables";
import { PURCHASES_KEY_PREFIX, type Purchase } from "./costing/purchases";
import { vatBasisFrom } from "./vatBasis";
import { HOMETAX_KEY, hometaxMonth, hometaxSettled, type HometaxStore } from "./hometax";
import { monthSummary, todayStr } from "./daily";
import { effectiveChannelSales } from "./effective";
import { fixedCostGaps, FIXED_COSTS_KEY, type FixedCost } from "./fixedCosts";
import { EMPTY_FIXED_LABOR, FIXED_LABOR_KEY, type FixedLabor } from "./labor";
import { nextMonth, prevMonth } from "./month";
import { buildJournal, type JournalEntry } from "./journal";
import { HISTORY_KEY, pnlSales, type HistoryDay } from "./history";
import { computePnl, type Pnl } from "./pnl";
import { HOLIDAYS_KEY, SETTLEMENT_ADJUSTMENTS_KEY, SETTLEMENT_RULES_KEY, settleChannel, type ChannelSettlementSummary, type SettlementAdjustment, type SettlementRule } from "./settlement";
import type { Store } from "./storage";
import type { DailySale, Month, Transaction } from "./types";

// 정산 규칙이 있는 채널마다 이 달 매출 ↔ 통장 입금 짝 맞추기. 손익 탭(useSettlement)과 1년 화면이 같이 쓴다.
export function monthSettlements(
  month: Month,
  rules: SettlementRule[],
  channels: Channel[],
  dailySales: DailySale[],
  txsAll: Transaction[], // 이 달 + 다음 달 초 통장 (이 달 주문분 정산이 다음 달에 들어온다)
  lastBankDate: string,
  holidays: string[],
  adjustments: SettlementAdjustment[],
): ChannelSettlementSummary[] {
  if (!dailySales.some((s) => s.date.startsWith(month))) return [];
  const settleable = channels.filter((c) => c.active && c.kind !== "cash");
  return rules.filter((r) => settleable.some((c) => c.id === r.channel)).map((r) => settleChannel(r.channel, month, r, dailySales, txsAll, lastBankDate, holidays, adjustments));
}

// 나중에 생긴 기본 채널(현금영수증·계좌이체 등)은 저장해 둔 목록에 더해 준다 (useDaily와 같게)
export const mergeChannels = (saved: Channel[] | null) =>
  saved?.length ? [...saved, ...DEFAULT_CHANNELS.filter((d) => !saved.some((c) => c.id === d.id))] : DEFAULT_CHANNELS;

export interface MonthPnlRow {
  month: Month;
  pnl: Pnl;
  empty: boolean; // 그 달 자료가 하나도 없음
  closed: boolean;
  journal: JournalEntry[]; // 복식장부 자동 분개 (재무상태표에서 시작 달부터 쌓는다)
}

// 여러 달 손익을 한 번에 — 1년 화면용. 계산은 손익 탭과 똑같다 (useMonthPnl과 같은 재료, 같은 함수).
export async function loadMonthPnls(store: Store, months: Month[]): Promise<MonthPnlRow[]> {
  const [rules, holidays, adjustments, channelsSaved, staff, fixedLabor, fixedCosts, uploads] = await Promise.all([
    store.getSetting<SettlementRule[]>(SETTLEMENT_RULES_KEY),
    store.getSetting<string[]>(HOLIDAYS_KEY),
    store.getSetting<SettlementAdjustment[]>(SETTLEMENT_ADJUSTMENTS_KEY),
    store.getSetting<Channel[]>("channels"),
    store.listStaff(),
    store.getSetting<FixedLabor>(FIXED_LABOR_KEY),
    store.getSetting<FixedCost[]>(FIXED_COSTS_KEY),
    store.listUploads(),
  ]);
  const hometax = await store.getSetting<HometaxStore>(HOMETAX_KEY);
  const settled = (await store.getSetting<PayablesSetting>(PAYABLES_KEY))?.settled ?? {};
  const history = (await store.getSetting<HistoryDay[]>(HISTORY_KEY)) ?? [];
  const channels = mergeChannels(channelsSaved);
  const lastBankDate = uploads.reduce((a, u) => (u.to > a ? u.to : a), "");
  const labor = fixedLabor ?? EMPTY_FIXED_LABOR;

  return Promise.all(
    months.map(async (month): Promise<MonthPnlRow> => {
      const [txs, nextTxs, saved, daily, prevDaily, nextDaily, shifts, purchases, closing] = await Promise.all([
        store.listTransactions(month),
        store.listTransactions(nextMonth(month)),
        store.listChannelSales(month),
        store.listDailySales(month),
        // 지난달 말·다음 달 초 매출도 넘긴다 — 통장 입금 한 건에 두 달 주문분이 섞여 들어온다 (lib/settlement.ts)
        store.listDailySales(prevMonth(month)),
        store.listDailySales(nextMonth(month)),
        store.listShifts(month),
        store.getSetting<Purchase[]>(PURCHASES_KEY_PREFIX + month),
        store.getClosing(month),
      ]);
      const results = monthSettlements(month, rules ?? [], channels, [...daily, ...prevDaily, ...nextDaily], [...txs, ...nextTxs], lastBankDate, holidays ?? [], adjustments ?? []);
      const sales = effectiveChannelSales(month, saved, daily, channels, results);
      const summary = monthSummary(month, daily, shifts, staff);
      // 외상 재료비는 거래처별로 센다 — 영수증 없는 결제가 다른 거래처 외상을 깎지 않게 (2026-12-02)
      const material = { unpaid: materialUnpaidByVendor(purchases ?? [], txs, settled).total };
      const vat = vatBasisFrom(purchases ?? [], undefined, hometaxSettled(month, todayStr()) ? hometaxMonth(hometax, month, purchases ?? []) : null, txs);
      const ps = pnlSales(month, daily, sales, history, txs);
      const pnl0 = computePnl(txs, ps.sales, { hourly: summary.labor, salary: labor.salary, insurance: labor.insurance }, material, fixedCostGaps(fixedCosts ?? [], txs, month), vat);
      const pnl = ps.fromHistory ? { ...pnl0, revenueBasis: "지난 매출" as const } : pnl0;
      const journal = buildJournal({ month, txs, sales: ps.sales, channels, purchases: purchases ?? [], pnl, vat });
      return { month, pnl, empty: txs.length === 0 && sales.length === 0, closed: !!closing?.closedAt, journal };
    }),
  );
}
