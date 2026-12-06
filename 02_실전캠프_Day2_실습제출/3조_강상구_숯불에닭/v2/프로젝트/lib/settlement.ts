import { channelKind, type ChannelId } from "./categories";
import { shiftDate } from "./daily";
import { nextMonth, prevMonth } from "./month";
import type { DailySale, Month, Transaction } from "./types";

// 이 달 묶음이 받을 수 있는 입금의 범위. 그 밖의 입금은 다른 달 주문분이라 "짝이 안 맞는 입금"으로 띄우지 않는다.
//  - 이 달 첫 입금 예정일보다 앞이면서, 지난달 말일 매출의 입금 예정일 + 1영업일(밤 12시 넘은 결제) 안 = 지난달 말 주문분
//    (그 달 화면에서 짝을 맞춘다). 그보다 늦은 것(환급만 따로 들어온 입금 등)은 그대로 띄운다.
//  - 다음 달이면서 이 달 마지막 입금 예정일 + 2영업일 뒤 = 다음 달 주문분
// 이 달 매출 묶음이 하나도 없으면 범위를 두지 않는다 (매출 미입력을 알려야 하니까).
function outsideMonthWindow(date: string, month: Month, payouts: string[], holidays: string[], rule: SettlementRule): boolean {
  if (!payouts.length) return false;
  const sorted = [...payouts].sort();
  const prevLastDay = shiftDate(month + "-01", -1);
  const prevBound = addBusinessDays(payoutDate(prevLastDay, rule, holidays), 1, holidays);
  if (date < sorted[0] && date <= prevBound) return true;
  const nextStart = nextMonth(month) + "-01";
  if (date < nextStart) return false;
  // 다음 달 1일 매출의 입금 예정일부터는 다음 달 주문분이 섞여 들어온다
  return date > addBusinessDays(sorted[sorted.length - 1], 2, holidays) || date >= payoutDate(nextStart, rule, holidays);
}

// 정산 주기 규칙 — "언제 주문(매출)한 돈이 언제 통장에 들어오나"
//  - days:   매출일 + N영업일 뒤에 그날 매출분이 들어온다 (카드사, 배달앱 일 정산)
//  - weekly: 매주 weekday요일에 지난주(월~일) 매출분이 한 번에 들어온다 (주 단위 정산 앱)
export interface SettlementRule {
  channel: ChannelId;
  mode: "days" | "weekly" | "calendar";
  days: number; // days 모드: 영업일 수 (0이면 당일) / calendar 모드: 달력 날짜 수 (도착일이 쉬는 날이면 다음 영업일)
  weekday: number; // weekly 모드: 0=월 … 6=일
  manual?: boolean; // 쿠팡이츠처럼 사장님이 사장님 사이트에서 직접 출금 신청해야 통장에 들어오는 앱.
  //   정산 예정일 뒤에 늦게 들어오거나 며칠치가 한 번에 들어와도, 입금 순서대로 그때까지 정산된 매출 묶음에 붙인다.
}

export const SETTLEMENT_RULES_KEY = "settlement_rules";
export const SETTLEMENT_ADJUSTMENTS_KEY = "settlement_adjustments";

// 입금에 이 채널 정산금이 아닌 돈이 섞였을 때 그만큼을 빼고 짝을 맞추기 위한 표시. 두 가지가 있다.
//  - kind "refund"(기본): 환급·지원금 (쿠팡이츠 상생 요금제 월 환급 등).
//    수수료를 돌려받은 것이니 그 달 수수료 합계에서도 뺀다.
//  - kind "other": 다른 채널 매출 몫. 배민 만나서 카드결제는 손님 카드로 받아서 그 카드사 입금에 섞여 들어오는데,
//    포스에는 "배민 후불카드"로 찍혀 카드 채널 매출에는 없다 (2026-11-04 BC카드: 배민 후불카드 32,400원분이 섞였다).
//    환급이 아니라 그냥 다른 채널 돈이므로 수수료에서 빼지 않는다 — 빼면 그 카드사 수수료가 음수로 보인다.
export type AdjustmentKind = "refund" | "other";
export interface SettlementAdjustment {
  channel: ChannelId;
  date: string; // 통장 입금일
  amount: number; // 입금 중 이 채널 정산금이 아닌 부분
  note: string; // "상생 요금제 월 환급", "배민 만나서 카드결제분" 등
  kind?: AdjustmentKind; // 없으면 "refund" (전에 저장해 둔 것은 다 환급이었다)
}
export const adjustmentKind = (a: SettlementAdjustment | undefined): AdjustmentKind => a?.kind ?? "refund";
// 입금이 통째로 이 채널 정산금이 아니면(환급만 들어온 입금 등) 매출 묶음을 가져가지 않고, "짝이 안 맞는 입금"으로도 띄우지 않는다
const fullyOutside = (a: SettlementAdjustment | undefined, amount: number) => !!a && a.amount >= amount;

// 이 달 수수료에서 뺄 환급 — 한 환급은 한 달에서만 뺀다.
//  - 정산 입금에 섞인 환급: 그 입금이 붙은 이 달 묶음(extra)에서
//  - 환급만 따로 들어온 입금: 들어온 달에서
// (2026-10-19 전에는 그 채널의 환급을 달 구분 없이 다 빼서, 9월·10월 쿠팡이츠 수수료에서 두 환급이 두 번씩 빠졌다)
function refundsOf(month: Month, settlements: Settlement[], adj: Map<string, SettlementAdjustment>, deposits: Map<string, number>): number {
  // 다른 채널 매출 몫("other")은 환급이 아니라 그냥 남의 돈이므로 수수료에서 빼지 않는다
  // 묶음에 스스로 적힌 종류(extraKind)를 먼저 본다 — 장부가 알아서 찾은 배민 후불카드 몫은 adj에 없다
  const refundOnly = (s: Settlement) => (s.extraKind ?? adjustmentKind(adj.get(s.payout))) === "refund";
  // 묶음에 섞인 환급도 그 달 몫만 (달 경계 묶음·다른 달 묶음의 환급을 이 달에서 빼면 수수료가 음수로 보인다)
  const mixed = settlements.reduce((a, s) => a + (refundOnly(s) ? Math.round((s.extra ?? 0) * monthShare(s)) : 0), 0);
  const alone = [...adj.values()]
    .filter((a) => a.date.startsWith(month) && adjustmentKind(a) === "refund" && fullyOutside(a, deposits.get(a.date) ?? 0))
    .reduce((a, x) => a + x.amount, 0);
  return mixed + alone;
}

export const HOLIDAYS_KEY = "holidays"; // "2026-10-03" 같은 날짜 목록

const dow = (date: string) => (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7; // 월=0

export function isBusinessDay(date: string, holidays: string[] = []): boolean {
  const d = dow(date);
  return d < 5 && !holidays.includes(date);
}

// 영업일 N일 뒤 (주말·공휴일은 건너뜀). 도착일이 휴일이면 다음 영업일로 민다.
export function addBusinessDays(date: string, n: number, holidays: string[] = []): string {
  let d = date;
  let left = n;
  while (left > 0) {
    d = shiftDate(d, 1);
    if (isBusinessDay(d, holidays)) left -= 1;
  }
  while (!isBusinessDay(d, holidays)) d = shiftDate(d, 1);
  return d;
}

// 그 매출일의 돈이 들어올 날
export function payoutDate(saleDate: string, rule: SettlementRule, holidays: string[] = []): string {
  // +0영업일은 "그날 바로"라는 뜻이라 주말·공휴일로 밀지 않는다 (손님 계좌이체는 토·일에도 그 자리에서 들어온다)
  if (rule.mode === "days" && rule.days === 0) return saleDate;
  if (rule.mode === "days") return addBusinessDays(saleDate, rule.days, holidays);
  if (rule.mode === "calendar") {
    // 달력으로 N일 뒤, 그날이 주말·공휴일이면 다음 영업일 (삼성카드: 금·토 매출이 월요일에 한 번에)
    let p = shiftDate(saleDate, rule.days);
    while (!isBusinessDay(p, holidays)) p = shiftDate(p, 1);
    return p;
  }
  // weekly: 매출일이 속한 주(월~일)의 다음 주 weekday요일
  const monday = shiftDate(saleDate, -dow(saleDate));
  let p = shiftDate(monday, 7 + rule.weekday);
  while (!isBusinessDay(p, holidays)) p = shiftDate(p, 1);
  return p;
}

// 한 정산 묶음: days 모드면 하루치, weekly 모드면 한 주치
export interface Settlement {
  channel: ChannelId;
  from: string; // 매출 기간
  to: string;
  sales: number; // 그 묶음 전체 매출(주문금액). 달 경계에선 지난달 말·다음 달 초 몫이 섞인다
  monthSales: number; // 그중 이 달 주문분 — 달별 합계는 이 몫만 가져간다
  payout: string; // 들어와야 할 날
  deposit: number; // 그날 통장에 실제로 들어온 돈 (같은 채널)
  fee: number; // sales − deposit (입금이 있을 때만)
  feeRate: number | null; // %
  status: "일치" | "차이" | "미입금" | "예정" | "매출없음" | "출금 확인 필요";
  extra?: number; // 입금에 섞인 환급·다른 채널 몫 (표시용). fee·status는 이걸 뺀 입금으로 계산
  extraKind?: AdjustmentKind; // 그게 환급인가 다른 채널 매출 몫인가
  note?: string;
}

// 입금이 매출의 floor 미만이거나 매출보다 많으면 "차이"(추가 공제·누락·다른 돈이 섞임), 그 안이면 수수료만 뗀 정상 입금으로 본다.
// 카드는 수수료 1~3%라 70%, 배달앱은 배달비·광고비·부가세까지 빠져 작은 주문은 60%대도 흔하니 50%.
export const floorOf = (channel: ChannelId) => (channelKind(channel) === "delivery" ? 0.5 : 0.7);
function judge(sales: number, deposit: number, floor = 0.7): Settlement["status"] {
  return deposit < sales * floor || deposit > sales * (1 + MISMATCH_TOLERANCE) ? "차이" : "일치";
}

/** 이 묶음에서 이 달이 가져갈 몫 (달 경계가 아니면 1) */
const monthShare = (s: Settlement) => (s.sales > 0 ? s.monthSales / s.sales : 1);

export interface ChannelSettlementSummary {
  channel: ChannelId;
  sales: number; // 이 달 주문분 매출
  deposited: number; // 그중 실제 입금 확인된 정산금액
  fee: number;
  feeRate: number | null; // 입금 확인된 분에 대한 수수료율
  pending: number; // 입금 예정 또는 직접 출금 확인이 필요한 매출 (월말 미입금액에 해당)
  missing: number; // 입금일이 지났는데 안 들어온 매출
  settlements: Settlement[];
  unmatchedDeposits: { date: string; amount: number }[]; // 매출 묶음과 짝이 안 맞는 입금
  cashReceiptDeposits?: { date: string; amount: number }[]; // 손님 이체로 들어왔는데 매출은 현금영수증으로 적힌 몫
}

// 채널·날짜별 통장 입금 합계
function depositsByDate(txs: Transaction[], channel: ChannelId): Map<string, number> {
  const m = new Map<string, number>();
  // v1 때 "hall"(홀 전체)로 분류된 카드 입금은 hall_card로 본다
  const same = (c: string | null) => c === channel || (channel === "hall_card" && c === "hall");
  for (const t of txs) if (same(t.channel) && t.in > 0) m.set(t.date, (m.get(t.date) ?? 0) + t.in);
  return m;
}

// 채널·날짜별 통장 입금을 건별로 (같은 날 두 건이 들어오면 나눠 볼 수 있게)
function depositItemsByDate(txs: Transaction[], channel: ChannelId): Map<string, number[]> {
  const m = new Map<string, number[]>();
  const same = (c: string | null) => c === channel || (channel === "hall_card" && c === "hall");
  for (const t of txs) if (same(t.channel) && t.in > 0) m.set(t.date, [...(m.get(t.date) ?? []), t.in]);
  return m;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
export const MISMATCH_TOLERANCE = 0.005; // 0.5% 이내 차이는 "일치"로 본다 (반올림 등)

// 이 달 주문분을 규칙대로 묶어 통장 입금과 짝 맞춘다.
//  txs: 이 달 + 다음 달 초 통장 거래 (다음 달 파일이 아직 없으면 그 뒤 정산은 "예정")
//  lastBankDate: 올린 통장 내역의 마지막 날짜. 그 뒤로 들어올 돈은 "예정", 그 전인데 없으면 "미입금"
export function settleChannel(
  channel: ChannelId,
  month: Month,
  rule: SettlementRule,
  dailySales: DailySale[],
  txs: Transaction[],
  lastBankDate: string,
  holidays: string[] = [],
  adjustments: SettlementAdjustment[] = [],
): ChannelSettlementSummary {
  const deposits = depositsByDate(txs, channel);
  const adj = new Map(adjustments.filter((a) => a.channel === channel).map((a) => [a.date, a]));
  const floor = floorOf(channel);
  const mine = dailySales.filter((s) => s.channel === channel && s.date.startsWith(month));
  const daily = mine; // 달 합계(sales)는 이 달 주문분만

  // 묶음 만들기 — 입금일이 기준이다.
  // 통장 입금 한 건에는 두 달 주문분이 섞여 들어온다 (2026-11-03 국민카드: 10/30·10/31분 712,000 + 11/1분 198,000 = 입금 901,724).
  // 그 달 매출만 보고 묶으면 11월 묶음이 입금 전체를 가져가 수수료가 −703,724원(−355%)으로 찍혔다.
  // 그래서 같은 입금일로 들어오는 다른 달 매출(지난달 말·다음 달 초)도 같은 묶음에 담고,
  // 수수료·일치 판정은 묶음 전체로 하고 달별 합계는 monthSales 몫만 가져간다. (2026-11-06)
  // 입금은 하루 이틀 밀려 들어오기도 해서(자정 넘어 받은 결제는 카드사가 다음 날 것으로 쳐서) 이웃 묶음끼리 합쳐야 맞는다.
  // 그래서 지난달·다음 달 매출을 다 담아 묶고 짝을 맞춘 뒤, 이 달 몫이 없는 묶음은 마지막에 뺀다.
  // (2026-11 신한카드: 10/29분 472,000 중 일부가 11/3에 밀려 들어와, 10/29 묶음이 없으면 11/3 입금이 과다로 보였다)
  const near = new Set([prevMonth(month), month, nextMonth(month)]);
  const others = dailySales.filter((s) => s.channel === channel && !s.date.startsWith(month) && near.has(s.date.slice(0, 7)));

  const groups = new Map<string, { from: string; to: string; sales: number; monthSales: number }>();
  for (const s of [...mine, ...others]) {
    const payout = payoutDate(s.date, rule, holidays);
    const g = groups.get(payout) ?? { from: s.date, to: s.date, sales: 0, monthSales: 0 };
    g.from = g.from < s.date ? g.from : s.date;
    g.to = g.to > s.date ? g.to : s.date;
    g.sales += s.amount;
    if (s.date.startsWith(month)) g.monthSales += s.amount;
    groups.set(payout, g);
  }

  if (rule.manual) return settleManual(channel, month, groups, deposits, daily, lastBankDate, adj, holidays, rule);

  const used = new Set<string>();
  const settlements: Settlement[] = [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([payout, g]) => {
      const raw = deposits.get(payout) ?? 0;
      if (raw > 0) used.add(payout);
      const a = adj.get(payout);
      const deposit = a ? raw - a.amount : raw;
      let status: Settlement["status"];
      if (g.sales === 0) status = "매출없음";
      else if (raw > 0) status = judge(g.sales, deposit, floor);
      else status = payout > lastBankDate ? "예정" : "미입금";
      const fee = raw > 0 ? g.sales - deposit : 0;
      return {
        channel,
        from: g.from,
        to: g.to,
        sales: g.sales,
        monthSales: g.monthSales,
        payout,
        deposit,
        fee,
        feeRate: raw > 0 && g.sales > 0 ? round1((fee / g.sales) * 100) : null,
        status,
        ...(a ? { extra: a.amount, extraKind: adjustmentKind(a), note: a.note } : {}),
      };
    });

  if (channelKind(channel) === "card") absorbMeetPayCard(settlements, dailySales, adj, floor);

  // 하루 이틀 늦게 들어온 입금: "미입금" 묶음 바로 뒤(3영업일 안)의 묶음이 "입금이 매출보다 많은 차이"면, 두 묶음이 한 번에 들어온 것으로 보고 합친다
  for (let i = 0; i < settlements.length; i++) {
    const a = settlements[i];
    if (a.status !== "미입금") continue;
    const b = settlements[i + 1];
    if (!b || b.status !== "차이" || b.deposit <= b.sales || b.payout > addBusinessDays(a.payout, 3, holidays)) continue;
    const sales = a.sales + b.sales;
    const merged: Settlement = { ...b, from: a.from, to: b.to, sales, monthSales: a.monthSales + b.monthSales, fee: sales - b.deposit, feeRate: round1(((sales - b.deposit) / sales) * 100), status: judge(sales, b.deposit, floor) };
    if (merged.status !== "일치") continue;
    settlements.splice(i, 2, merged);
  }

  splitSameDayDeposits(settlements, depositItemsByDate(txs, channel), floor, adj);

  // 한 묶음이 두 번에 나눠 들어온 입금: 장부는 영업일(자정 넘어 받은 결제도 그날)로 적고, 카드사는 달력 날짜로 정산한다.
  // 그래서 밤 12시를 넘겨 받은 결제는 하루 늦게 따로 들어온다 (2026-10-13 국민카드: 0시 0분 25초 결제 95,000원이 10/16에 따로).
  // 입금이 모자란 묶음(차이·미입금) 바로 뒤 2영업일 안에, 다른 묶음의 입금일이 아니고 아직 아무 데도 안 붙은 입금이 있고,
  // 그걸 더하면 "일치"가 되면 합친다. 한쪽이라도 안 맞으면 그냥 둔다.
  const payoutDays = new Set(settlements.map((s) => s.payout));
  for (let i = 0; i < settlements.length; i++) {
    const a = settlements[i];
    const short = a.status === "미입금" || (a.status === "차이" && a.deposit < a.sales);
    if (!short || adj.has(a.payout)) continue;
    const limit = addBusinessDays(a.payout, 2, holidays);
    const late = [...deposits.entries()]
      .filter(([d]) => d > a.payout && d <= limit && d <= lastBankDate && !used.has(d) && !payoutDays.has(d))
      .sort((x, y) => x[0].localeCompare(y[0]))
      .find(([, amt]) => judge(a.sales, a.deposit + amt, floor) === "일치");
    if (!late) continue;
    const [date, amt] = late;
    const deposit = a.deposit + amt;
    used.add(date);
    settlements[i] = {
      ...a,
      deposit,
      fee: a.sales - deposit,
      feeRate: round1(((a.sales - deposit) / a.sales) * 100),
      status: "일치",
      note: a.deposit > 0 ? `나머지 ${amt.toLocaleString("ko-KR")}원이 ${date}에 따로 들어왔어요 (밤 12시 넘어 받은 결제는 카드사가 다음 날 것으로 쳐요)` : `${date}에 하루 늦게 들어왔어요`,
    };
  }

  // 일부만 들어왔고 나머지가 들어올 날(2영업일 안)이 아직 통장 자료 뒤면 "차이"가 아니라 "예정" — 통장을 더 받으면 위 규칙으로 합쳐진다.
  // (2026-10-19 롯데카드: 20:31 결제 107,000원은 10/21, 0시 9분 결제 129,000원은 카드사 기준 10/20 거래라 10/22 — 10/21까지 통장만 있어 수수료 55%로 보였다)
  for (let i = 0; i < settlements.length; i++) {
    const a = settlements[i];
    if (a.status !== "차이" || a.deposit <= 0 || a.deposit >= a.sales || adj.has(a.payout)) continue;
    // 입금일 뒤로 통장 자료가 하루라도 있으면 그대로 "차이" (다음 날 통장에도 없었다는 뜻)
    if (lastBankDate > a.payout) continue;
    const limit = addBusinessDays(a.payout, 2, holidays);
    settlements[i] = { ...a, fee: 0, feeRate: null, status: "예정", note: `${a.deposit.toLocaleString("ko-KR")}원만 먼저 들어왔어요 — 나머지는 ${limit}까지 따로 들어올 수 있어요 (밤 12시 넘어 받은 결제는 카드사가 다음 날 것으로 쳐요)` };
  }

  // 이웃한 두 묶음이 서로 모자라고 넘칠 때: 밤 12시 넘어 받은 결제가 장부에선 앞날, 카드사에선 다음 날이라
  // 앞 묶음 입금은 모자라고 뒤 묶음 입금은 그만큼 많다. 둘 중 하나가 "차이"이고, 합치면 "일치"면 한 묶음으로 본다.
  for (let i = 0; i + 1 < settlements.length; i++) {
    const a = settlements[i];
    const b = settlements[i + 1];
    if (a.deposit <= 0 || b.deposit <= 0 || a.extra || b.extra) continue;
    if (a.status !== "차이" && b.status !== "차이") continue;
    if (!(a.deposit < a.sales && b.deposit > b.sales)) continue;
    if (b.payout > addBusinessDays(a.payout, 2, holidays)) continue;
    const sales = a.sales + b.sales;
    const deposit = a.deposit + b.deposit;
    if (judge(sales, deposit, floor) !== "일치") continue;
    settlements.splice(i, 2, {
      ...b,
      from: a.from,
      to: b.to,
      sales,
      monthSales: a.monthSales + b.monthSales,
      deposit,
      fee: sales - deposit,
      feeRate: round1(((sales - deposit) / sales) * 100),
      status: "일치",
      note: `${a.payout}·${b.payout} 두 번에 나눠 들어왔어요 (밤 12시 넘어 받은 결제는 카드사가 다음 날 것으로 쳐요)`,
    });
  }

  const deposited = settlements.filter((s) => s.status === "일치" || s.status === "차이");
  const salesDeposited = deposited.reduce((a, s) => a + s.monthSales, 0);
  const refunds = refundsOf(month, settlements, adj, deposits);
  // 달 경계 묶음은 그 달 몫(monthSales ÷ sales)만 가져간다. 두 달을 합치면 묶음 전체와 같아진다
  const fee = deposited.reduce((a, s) => a + Math.round(s.fee * monthShare(s)), 0) - refunds; // 환급은 수수료를 돌려받은 것

  // 이 달 입금 중 어느 묶음에도 안 붙은 것. 지난달 말·다음 달 주문분 입금은 빼고 (outsideMonthWindow)
  const monthStart = month + "-01";
  const groupPayouts = [...groups.keys()];
  const stray = [...deposits.entries()]
    .filter(([date, amount]) => date >= monthStart && date <= lastBankDate && !used.has(date) && !fullyOutside(adj.get(date), amount) && !outsideMonthWindow(date, month, groupPayouts, holidays, rule))
    .map(([date, amount]) => ({ date, amount }))
    .sort((a, b) => a.date.localeCompare(b.date));
  // 손님이 계좌이체로 보내고 현금영수증을 끊어 달라고 하면, 돈은 통장(계좌이체)으로 들어오는데
  // 매출은 포스가 찍은 대로 현금영수증 칸에 적힌다. 그래서 계좌이체 쪽은 입금만 남아 짝이 안 맞아 보인다.
  // 같은 날 현금영수증 매출이 그 입금만큼 있으면 그 몫으로 보고 경고에서 뺀다 — 매출이 빠진 게 아니라 다른 칸에 있다.
  // (2026-11-07 사장님: 11/2 이체 255,000원 — "계좌이체인데 현금영수증 발행이라 거기에 들어갔을거야")
  const unmatchedDeposits = stray.filter((d) => !isCashReceiptShare(channel, d, dailySales));
  const cashReceiptDeposits = stray.filter((d) => isCashReceiptShare(channel, d, dailySales));

  return {
    channel,
    sales: daily.reduce((a, s) => a + s.amount, 0),
    deposited: deposited.reduce((a, s) => a + Math.round(s.deposit * monthShare(s)), 0) + refunds,
    fee,
    feeRate: salesDeposited > 0 ? round1((fee / salesDeposited) * 100) : null,
    pending: settlements.filter((s) => s.status === "예정").reduce((a, s) => a + s.monthSales, 0),
    missing: settlements.filter((s) => s.status === "미입금").reduce((a, s) => a + s.monthSales, 0),
    settlements: settlements.filter((s) => s.monthSales > 0), // 다른 달 주문분만 든 묶음은 이 달 표에서 뺀다
    unmatchedDeposits,
    cashReceiptDeposits,
  };
}

/**
 * 손님 이체로 들어왔는데 매출은 현금영수증 칸에 적힌 몫인가.
 * 현금영수증 칸에는 현금으로 받은 것과 이체로 받은 것이 섞여 있어서(끊어 준 사실만 같다) 장부가 혼자 가릴 수 없다.
 * 그래서 날짜가 같고 그날 현금영수증 매출이 이 입금만큼 되는, 설명이 되는 경우만 넘긴다.
 */
function isCashReceiptShare(channel: ChannelId, d: { date: string; amount: number }, dailySales: DailySale[]): boolean {
  if (channel !== "hall_transfer") return false;
  const receipt = dailySales.filter((s) => s.channel === "hall_cash_receipt" && s.date === d.date).reduce((a, s) => a + s.amount, 0);
  return receipt > 0 && d.amount <= receipt;
}

// 배민 만나서 카드결제(「배민 후불카드」)는 손님 카드로 받아 그 카드사 입금에 섞여 들어온다. 포스 카드 매출엔 없다.
// 입금이 매출보다 많은 카드 묶음이, 같은 매출일의 후불카드를 더하면 "일치"가 되면 그 몫을 다른 채널 몫으로 뺀다.
// 수수료는 두 몫이 같은 비율로 낸 것으로 나눈다.
// (2026-12-07: 12/1 후불카드 24,800원을 장부에 넣어 뒀는데 정산 탭이 12/3 NH 입금 +24,164를 「다른 채널 몫?」으로만 띄웠다.
//  그걸 보고 사장님께 같은 걸 또 물었다. 11/4 BC카드 32,400원은 손으로 표시해야 했다)
// 손으로 표시해 둔 몫(adj)이 있는 입금은 건드리지 않는다.
const MEET_CARD = "baemin_card";
function absorbMeetPayCard(settlements: Settlement[], dailySales: DailySale[], adj: Map<string, SettlementAdjustment>, floor: number) {
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    if (s.status !== "차이" || s.deposit <= s.sales || adj.has(s.payout)) continue;
    const meet = dailySales.filter((d) => d.channel === MEET_CARD && d.date >= s.from && d.date <= s.to && d.amount > 0);
    const total = meet.reduce((a, d) => a + d.amount, 0);
    if (total <= 0 || judge(s.sales + total, s.deposit, floor) !== "일치") continue;
    const extra = Math.round((total * s.deposit) / (s.sales + total));
    const deposit = s.deposit - extra;
    const days = meet.map((d) => d.date.slice(5)).join("·");
    settlements[i] = {
      ...s,
      deposit,
      fee: s.sales - deposit,
      feeRate: round1(((s.sales - deposit) / s.sales) * 100),
      status: judge(s.sales, deposit, floor),
      extra,
      extraKind: "other",
      note: `배민 후불카드 ${days}분 ${total.toLocaleString("ko-KR")}원이 같이 들어왔어요 (문 앞에서 카드로 받은 만나서결제)`,
    };
  }
}

// 같은 날 들어온 입금이 여러 건이면 한 묶음이 다 가져가지 않는다.
// 배달앱이 연휴 앞뒤로 다음 묶음 몫까지 하루에 같이 보내는 일이 있다(2026-09-23 배민: 09-18~20분과 09-21분이 같은 날).
// 뒤쪽 "미입금" 묶음에 한 건을 떼어 줬을 때 양쪽 다 맞으면 그렇게 나눈다. 한쪽이라도 안 맞으면 그냥 둔다.
function splitSameDayDeposits(
  settlements: Settlement[],
  items: Map<string, number[]>,
  floor: number,
  adj: Map<string, SettlementAdjustment>,
) {
  for (let i = 0; i < settlements.length; i++) {
    const a = settlements[i];
    if (a.status !== "일치" && a.status !== "차이") continue;
    if (adj.has(a.payout)) continue; // 환급이 섞인 입금은 건드리지 않는다
    const parts = items.get(a.payout);
    if (!parts || parts.length < 2) continue;
    for (let j = i + 1; j < settlements.length; j++) {
      const b = settlements[j];
      if (b.status !== "미입금") continue;
      const part = parts.find((n) => judge(b.sales, n, floor) === "일치");
      if (part === undefined) continue;
      const rest = a.deposit - part;
      if (rest <= 0 || judge(a.sales, rest, floor) !== "일치") continue;
      settlements[i] = { ...a, deposit: rest, fee: a.sales - rest, feeRate: round1(((a.sales - rest) / a.sales) * 100), status: "일치" };
      settlements[j] = { ...b, deposit: part, fee: b.sales - part, feeRate: round1(((b.sales - part) / b.sales) * 100), status: "일치", note: `${a.payout}에 ${a.from}~${a.to}분과 같이 들어왔어요` };
      break;
    }
  }
}

// 직접 출금 신청하는 앱: 입금을 날짜순으로 보며, 그 입금일까지 정산 예정일이 지난(아직 안 붙은) 매출 묶음을 한꺼번에 그 입금에 붙인다.
//  - 하루 늦게 출금해도, 이틀치를 한 번에 출금해도 짝이 맞는다.
//  - 붙일 묶음이 없는 입금(지난달 주문분 등)은 "짝이 안 맞는 입금"으로 남긴다.
//  - 정산일이 지나도 출금 신청·처리 여부는 알 수 없다. 입금 지연 대신 "출금 확인 필요"로 남긴다.
function settleManual(
  channel: ChannelId,
  month: Month,
  groups: Map<string, { from: string; to: string; sales: number; monthSales: number }>,
  deposits: Map<string, number>,
  daily: DailySale[],
  lastBankDate: string,
  adj: Map<string, SettlementAdjustment> = new Map(),
  holidays: string[] = [],
  rule?: SettlementRule,
): ChannelSettlementSummary {
  const floor = floorOf(channel);
  const bundles = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([payout, g]) => ({ payout, ...g, claimed: false }));
  const settlements: Settlement[] = [];
  const unmatchedDeposits: { date: string; amount: number }[] = [];
  const monthStart = month + "-01";
  const payouts = bundles.map((b) => b.payout);
  for (const [date, raw] of [...deposits.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (raw <= 0) continue;
    if (fullyOutside(adj.get(date), raw)) continue; // 환급만 들어온 입금은 매출 묶음을 가져가지 않는다
    const eligible = bundles.filter((b) => !b.claimed && b.payout <= date);
    if (eligible.length === 0) {
      if (date >= monthStart && date <= lastBankDate && !fullyOutside(adj.get(date), raw) && !(rule && outsideMonthWindow(date, month, payouts, holidays, rule))) unmatchedDeposits.push({ date, amount: raw });
      continue;
    }
    for (const b of eligible) b.claimed = true;
    const sales = eligible.reduce((a, b) => a + b.sales, 0);
    const monthSales = eligible.reduce((a, b) => a + b.monthSales, 0);
    const from = eligible[0].from;
    const to = eligible[eligible.length - 1].to;
    const a = adj.get(date);
    const amount = a ? raw - a.amount : raw;
    const fee = sales - amount;
    const status: Settlement["status"] = sales === 0 ? "매출없음" : judge(sales, amount, floor);
    settlements.push({ channel, from, to, sales, monthSales, payout: date, deposit: amount, fee, feeRate: sales > 0 ? round1((fee / sales) * 100) : null, status, ...(a ? { extra: a.amount, extraKind: adjustmentKind(a), note: a.note } : {}) });
  }
  for (const b of bundles) {
    if (b.claimed) continue;
    settlements.push({ channel, from: b.from, to: b.to, sales: b.sales, monthSales: b.monthSales, payout: b.payout, deposit: 0, fee: 0, feeRate: null, status: b.sales === 0 ? "매출없음" : b.payout > lastBankDate ? "예정" : "출금 확인 필요" });
  }
  settlements.sort((a, b) => a.from.localeCompare(b.from));
  const deposited = settlements.filter((s) => s.status === "일치" || s.status === "차이");
  const salesDeposited = deposited.reduce((a, s) => a + s.monthSales, 0);
  const refunds = refundsOf(month, settlements, adj, deposits);
  const fee = deposited.reduce((a, s) => a + Math.round(s.fee * monthShare(s)), 0) - refunds;
  return {
    channel,
    sales: daily.reduce((a, s) => a + s.amount, 0),
    deposited: deposited.reduce((a, s) => a + Math.round(s.deposit * monthShare(s)), 0) + refunds,
    fee,
    feeRate: salesDeposited > 0 ? round1((fee / salesDeposited) * 100) : null,
    pending: settlements.filter((s) => s.status === "예정" || s.status === "출금 확인 필요").reduce((a, s) => a + s.monthSales, 0),
    missing: settlements.filter((s) => s.status === "미입금").reduce((a, s) => a + s.monthSales, 0),
    settlements: settlements.filter((s) => s.monthSales > 0),
    unmatchedDeposits,
  };
}

// 지난달 주문분 중 이 달에 들어온 입금은 "지난달 묶음"이다. 이 달 입금 대조에서 그것을 빼기 위해 계산한다.
export function prevMonthPayoutsInto(month: Month, rule: SettlementRule, prevDaily: DailySale[], holidays: string[] = []): string[] {
  const days = new Set<string>();
  for (const s of prevDaily) {
    if (s.channel !== rule.channel) continue;
    const p = payoutDate(s.date, rule, holidays);
    if (p.startsWith(month)) days.add(p);
  }
  return [...days];
}

// 기본 규칙 — 각 사가 공개한 정산 안내를 기준으로 (2026-09-19 조사). 실제 입금과 다르면 정산 탭에서 고친다.
export const DEFAULT_RULES: SettlementRule[] = [
  { channel: "hall_card", mode: "days", days: 2, weekday: 0 }, // 카드사 일반: 매출일 + 2영업일
  { channel: "hall_transfer", mode: "days", days: 0, weekday: 0 }, // 손님 계좌이체: 그날 바로 들어온다
  { channel: "baemin", mode: "days", days: 3, weekday: 0 }, // 배민: 주문(구매확정)일 + 3영업일 (2022.2~)
  { channel: "coupang", mode: "days", days: 4, weekday: 0, manual: true }, // 쿠팡이츠: 매출 발생일 + 4영업일에 정산되지만 사장님이 직접 출금 신청해야 통장에 들어온다 (2026-09-19)
  { channel: "yogiyo", mode: "days", days: 5, weekday: 0 }, // 요기요: 결제일 + 5영업일 (2024.8~ 일 단위)
  { channel: "etc", mode: "days", days: 3, weekday: 0 }, // 땡겨요: 카드결제 D+3 오전 10시 (즉시출금 요청 시 D+1, 계좌이체는 D~D+1). 사장님 사이트 이용안내, 실제 입금으로 확인 2026-09-19
];

// 카드사별 기본 (매출일 + N영업일). 간편결제(카카오페이 등)는 정산기준일 + 1영업일
// 제로페이: 국내 결제는 결제일 + 2영업일(가맹점 안내), 알리페이·위챗 등 해외 결제는 + 4영업일(사장님 가맹점 화면 확인, 9/23).
// 숯불에닭의 제로페이 매출은 주로 알리페이 해외 결제라 4로 둔다.
export const CARD_RULE_DAYS: Record<string, number> = { card_easy: 1, card_zeropay: 4 };
export const DEFAULT_CARD_DAYS = 2;

// 규칙의 근거 — 화면에 "공식 안내 기준 / 확인 필요"로 보여 준다
export const RULE_NOTES: Record<string, { source: "official" | "general" | "unknown"; text: string }> = {
  hall_card: { source: "general", text: "카드사 일반 관행 D+2영업일. 카드사마다 D+1~3으로 다를 수 있어요" },
  card_bc: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_kb: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_shinhan: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_samsung: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_hyundai: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_lotte: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_hana: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_nh: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_woori: { source: "general", text: "카드사 일반 관행 D+2영업일" },
  card_easy: { source: "official", text: "카카오페이 안내: 정산기준일 + 1영업일 (네이버페이 등은 다를 수 있음)" },
  card_zeropay: { source: "general", text: "제로페이 국내 결제는 결제일 + 2영업일, 알리페이·위챗 같은 해외 결제는 + 4영업일(가맹점 화면 기준). 해외 결제가 대부분이라 4로 둠. 공휴일은 아래 공휴일 칸에 넣어야 빠져요" },
  baemin: { source: "official", text: "배민 안내: 주문일 + 3영업일 (주말·공휴일 제외)" },
  coupang: { source: "official", text: "쿠팡이츠 사장님 사이트 안내: 매출 발생일 + 4영업일. 직접 출금 신청해야 통장에 들어와서 늦거나 몰아서 들어올 수 있음" },
  yogiyo: { source: "official", text: "요기요 안내: 결제일 + 5영업일 (2024.8부터 일 단위)" },
  etc: { source: "official", text: "땡겨요 이용안내: 카드결제 D+3 오전 10시 (즉시출금 요청 시 D+1). 계좌이체는 당일~D+1" },
};
