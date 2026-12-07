"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMonth } from "@/components/AppShell";
import { ConfirmDialog, MoneyInput, Notice } from "@/components/ui";
import { CHANNELS_KEY, useDaily } from "@/components/useDaily";
import { CARD_PRESETS, groupChannels, type Channel, type ChannelKind } from "@/lib/categories";
import { CARD_RULE_DAYS, DEFAULT_CARD_DAYS, SETTLEMENT_RULES_KEY, type SettlementRule } from "@/lib/settlement";
import { newId } from "@/lib/classify";
import { EMPTY_FIXED_LABOR, FIXED_LABOR_KEY, type FixedLabor } from "@/lib/labor";
import { CardApprovalError, parseCardApproval, type ParsedCardApproval, mergeApprovalDay } from "@/lib/cardApproval";
import { DeliveryStatementError, parseBaeminStatement, type ParsedDeliveryStatement } from "@/lib/deliveryStatement";
import { dailyOrdersFromExport, type DailyOrderFillSet } from "@/lib/baemin/settle";
import { assignPayCard, parsePosDaily, posCardGaps, posOnlyFill, PosDailyError, type ParsedPosDaily, type PayCardAssign } from "@/lib/posDaily";
import { CARDSALES_KEY, type CardsalesData } from "@/lib/cardsales";
import { mergePosReports, parsePosAbcGrid } from "@/lib/costing/okpos";
import { POS_KEY_PREFIX, type PosSalesReport } from "@/lib/costing/types";
import { useExport } from "@/components/useExport";
import { checkDay, dayTotals, daysInMonth, hoursBetween, monthHoursByStaff, monthSummary, normalizeTime, shiftDate, todayStr, weekHoursByStaff, type DailyIssue } from "@/lib/daily";
import { num, pctText, won } from "@/lib/format";
import { monthLabel } from "@/lib/month";
import { getStore } from "@/lib/storage";
import { isBasic } from "@/lib/edition";
import type { DailySale, Shift, Staff } from "@/lib/types";
import { loadSampleData, SAMPLE_LABEL } from "@/lib/sampleData";
import { useWeather } from "@/components/useWeather";
import { buildPayslip } from "@/lib/payslip";
import { DEFAULT_PAY_DAYS, PAY_DAYS_KEY } from "@/lib/paydays";
import { KIND_ICON, expectedSales } from "@/lib/weather";

const DOW = ["월", "화", "수", "목", "금", "토", "일"];

// 출근·퇴근 시각 칸 — 브라우저 기본 시각 칸은 한국어에서 "오전/오후"만 보여 글자 칸으로 받고, 칸을 떠날 때 HH:MM으로 정리한다.
function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const n = normalizeTime(text);
    setText(n);
    if (n !== value) onChange(n);
  };
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      placeholder="18:00"
      className={`field num px-1 text-center ${text && !normalizeTime(text) ? "border-red-400" : ""}`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export default function TodayPage() {
  const { month, setMonth } = useMonth();
  const daily = useDaily(month);
  const today = todayStr();
  const [date, setDate] = useState(() => (today.startsWith(month) ? today : `${month}-01`));
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [cardRows, setCardRows] = useState<{ channel: string; amount: number }[]>([]);
  const [rows, setRows] = useState<{ staffId: string; start: string; end: string; hours: number }[]>([]);
  const [issues, setIssues] = useState<DailyIssue[]>([]);
  const [asking, setAsking] = useState<"check" | "overwrite" | null>(null);
  const [saved, setSaved] = useState(false);
  // 직원에게 카톡으로 보낼 급여 글 — 복사가 막힌 브라우저면 글상자로 띄워 직접 복사하게 한다
  const [payDays, setPayDays] = useState<number[]>(DEFAULT_PAY_DAYS);
  const [copiedStaff, setCopiedStaff] = useState<string | null>(null);
  const [payslipText, setPayslipText] = useState<string | null>(null);
  useEffect(() => {
    getStore()
      .getSetting<number[]>(PAY_DAYS_KEY)
      .then((v) => v?.length && setPayDays(v))
      .catch(() => {});
  }, []);
  async function copyPayslip(staffId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedStaff(staffId);
      setTimeout(() => setCopiedStaff(null), 2000);
    } catch {
      setPayslipText(text);
    }
  }
  const [showSettings, setShowSettings] = useState(false);
  const [help, setHelp] = useState(false);
  const [cardFile, setCardFile] = useState<{ parsed: ParsedCardApproval; name: string } | null>(null);
  const [cardFileMsg, setCardFileMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const cardFileRef = useRef<HTMLInputElement>(null);
  // 포스 일별종합 — 카드승인현황에 없는 간편결제를 채우고, 카드 합계를 포스 실매출과 대조한다.
  // 「바로 가져오기」로 받았을 때만 채워진다 (손으로 올린 엑셀에는 딸려 오지 않는다).
  const [posDaily, setPosDaily] = useState<ParsedPosDaily | null>(null);
  const [cardsales, setCardsales] = useState<CardsalesData | null>(null);
  useEffect(() => {
    void getStore().getSetting<CardsalesData>(CARDSALES_KEY).then((v) => setCardsales(v ?? null));
  }, []);
  const [deliveryFile, setDeliveryFile] = useState<{ parsed: ParsedDeliveryStatement; name: string } | null>(null);
  const [deliveryMsg, setDeliveryMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const deliveryFileRef = useRef<HTMLInputElement>(null);
  const [askFill, setAskFill] = useState(false);
  const exp = useExport();
  const weather = useWeather();
  const todayWeather = weather.weather.find((w) => w.date === date) ?? weather.forecast.find((w) => w.date === date);

  // 저장한 날 중 날씨가 빠진 날은 조용히 채운다 (실패해도 그냥 둔다)
  useEffect(() => {
    if (weather.loading || weather.fetching) return;
    weather.fillMissing().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weather.loading, weather.sales.length]);

  // 날짜와 달 선택을 서로 맞춘다. 어느 쪽이 바뀌었는지 보고 다른 쪽을 따라가게 한다 —
  // 전엔 날짜만 기준이라 위의 ◀ ▶ 로 달을 바꾸면 날짜가 그 달을 다시 끌어와 달이 안 넘어갔다 (2026-11-28).
  const prevSync = useRef({ date, month });
  useEffect(() => {
    const prev = prevSync.current;
    prevSync.current = { date, month };
    if (date.startsWith(month)) return;
    if (month !== prev.month && date === prev.date) {
      // 달을 바꿨다 → 그 달의 오늘(이번 달이면) 또는 1일로
      setDate(today.startsWith(month) ? today : `${month}-01`);
    } else {
      setMonth(date.slice(0, 7)); // 전날·다음날로 달을 넘겼다
    }
  }, [date, month, setMonth, today]);

  const active = daily.channels.filter((c) => c.active);
  const activeStaff = daily.staff.filter((s) => s.active);
  const past = daily.staff.filter((s) => !s.active); // 그만뒀지만 지난 근무 기록이 남아 있는 직원
  const existing = useMemo(() => dayTotals(date, daily.sales, daily.shifts, daily.staff), [date, daily.sales, daily.shifts, daily.staff]);

  // 그날 저장된 값을 입력 칸에 채운다
  useEffect(() => {
    if (daily.loading) return;
    setAmounts(Object.fromEntries(active.map((c) => [c.id, existing.byChannel[c.id] ?? 0])));
    const isCard = (id: string) => id === "hall_card" || id === "hall" || CARD_PRESETS.some((p) => p.id === id);
    const todayCards = Object.entries(existing.byChannel).filter(([id, amt]) => isCard(id) && amt > 0);
    if (todayCards.length) {
      setCardRows(todayCards.map(([channel, amount]) => ({ channel, amount })));
    } else {
      const lastDay = [...new Set(daily.sales.filter((x) => isCard(x.channel) && x.date < date).map((x) => x.date))].sort().pop();
      const lastCards = lastDay ? daily.sales.filter((x) => x.date === lastDay && isCard(x.channel)).map((x) => x.channel) : [];
      setCardRows((lastCards.length ? lastCards : ["hall_card"]).map((channel) => ({ channel, amount: 0 })));
    }
    setRows(daily.shifts.filter((s) => s.date === date).map((s) => ({ staffId: s.staffId, start: s.start ?? "", end: s.end ?? "", hours: s.hours })));
    setIssues([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daily.loading, date, daily.sales, daily.shifts, daily.channels]);

  // 날짜를 옮기면 "저장했어요" 표시를 지운다 (저장 뒤 다시 불러올 때는 남긴다)
  useEffect(() => {
    setSaved(false);
  }, [date]);

  const summary = useMemo(() => monthSummary(month, daily.sales, daily.shifts, daily.staff, today), [month, daily.sales, daily.shifts, daily.staff, today]);
  const week = useMemo(() => weekHoursByStaff(date, daily.shifts, daily.staff), [date, daily.shifts, daily.staff]);
  const staffMonth = useMemo(() => monthHoursByStaff(month, daily.shifts, daily.staff), [month, daily.shifts, daily.staff]);

  const cardTotal = cardRows.reduce((a, r) => a + r.amount, 0);
  const groups = groupChannels(daily.channels, amounts);
  const dayTotal = cardTotal + groups.cashTotal + groups.transferTotal + groups.deliveryTotal;
  const cardLabel = (id: string) => (id === "hall_card" || id === "hall" ? "카드 전체 / 기타" : CARD_PRESETS.find((p) => p.id === id)?.name ?? daily.channels.find((c) => c.id === id)?.name ?? id);
  const dayLabor = rows.reduce((a, r) => a + r.hours * (daily.staff.find((s) => s.id === r.staffId)?.wage ?? 0), 0);

  function trySave() {
    const found = checkDay(
      active.map((c) => ({ channelName: c.name, amount: amounts[c.id] ?? 0 })),
      rows.map((r) => ({ alias: daily.staff.find((s) => s.id === r.staffId)?.alias ?? "?", hours: r.hours })),
      summary.avgDailySales,
    );
    setIssues(found);
    if (found.some((i) => i.level === "error")) return;
    if (found.length) return setAsking("check");
    if (existing.entered && existing.sales !== dayTotal) return setAsking("overwrite");
    void save();
  }

  async function save() {
    setAsking(null);
    const store = getStore();
    const others: DailySale[] = active.filter((c) => c.kind !== "card" && (amounts[c.id] ?? 0) > 0).map((c) => ({ date, channel: c.id, amount: amounts[c.id] }));
    const cardSales: DailySale[] = [];
    for (const r of cardRows) {
      if (r.amount <= 0 || !r.channel) continue;
      const found = cardSales.find((x) => x.channel === r.channel);
      if (found) found.amount += r.amount;
      else cardSales.push({ date, channel: r.channel, amount: r.amount });
      const preset = CARD_PRESETS.find((p) => p.id === r.channel);
      if (preset) await ensureCardChannel(preset);
    }
    const sales = [...cardSales, ...others];
    const shifts: Shift[] = rows.filter((r) => r.staffId && r.hours > 0).map((r) => ({ date, staffId: r.staffId, hours: r.hours, start: r.start || undefined, end: r.end || undefined }));
    // 매출과 근무를 한 번에 저장 — 둘 중 하나만 남는 일이 없다 (내 PC 모드는 setItem 한 번)
    await store.batch([
      { kind: "dailySales", date, sales },
      { kind: "shifts", date, shifts },
    ]);
    await daily.reload();
    setSaved(true);
    weather.fillMissing().catch(() => {});
  }

  const dow = DOW[(new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7];

  // 포스 "승인현황 (카드승인현황)" 엑셀 → 날짜별 카드사 매출. 파일은 이 화면 안에서만 읽는다.
  async function readCardBytes(buf: ArrayBuffer, name: string) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(buf, { type: "array" });
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true }) as never[][];
    setCardFile({ parsed: parseCardApproval(grid), name });
  }
  async function readCardFile(file: File) {
    setCardFileMsg(null);
    setPosDaily(null); // 손으로 올린 엑셀에는 일별종합이 딸려 오지 않는다
    try {
      await readCardBytes(await file.arrayBuffer(), file.name);
    } catch (e) {
      setCardFileMsg({ tone: "error", text: e instanceof CardApprovalError ? e.message : `파일을 읽지 못했어요. 포스 승인현황 엑셀(.xls, .xlsx)이 맞나요? (${e instanceof Error ? e.message : e})` });
    } finally {
      if (cardFileRef.current) cardFileRef.current.value = "";
    }
  }

  // 오케이포스에서 바로 받기 — 리뷰 도우미가 Aside(사장님이 로그인해 둔 창)에서 승인현황 엑셀을 내려받아 건네준다.
  // 받은 파일은 위 "올리기"와 똑같이 미리보기 → 확인 → 넣기 로 간다. 로그인·비밀번호는 프로그램이 건드리지 않는다.
  const [posBusy, setPosBusy] = useState(false);
  const [prodMsg, setProdMsg] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  async function fetchFromPos() {
    setCardFileMsg(null);
    setProdMsg(null);
    setPosBusy(true);
    try {
      const helper = process.env.NEXT_PUBLIC_HELPER_URL || "http://127.0.0.1:4599";
      // 기본: 오늘까지 7일 (우리 시간 기준 — toISOString 은 세계시라 밤에는 하루가 밀린다)
      // 오늘까지 받는다 — 마감은 그날 밤에 하므로 어제까지만 받으면 오늘 장사분이 장부에 안 들어간다.
      // 장사 중에 눌러도 그때까지의 금액이 미리보기에 그대로 보이고, 나중에 다시 받으면 그 날짜가 덮인다.
      const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const to = local(new Date());
      const weekAgo = local(new Date(Date.now() - 6 * 86_400_000));
      const res = await fetch(`${helper}/okpos/fetch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: weekAgo, to }) });
      const j = (await res.json()) as { ok: boolean; message?: string; needLogin?: boolean; fileName?: string; base64?: string; from?: string; to?: string; daily?: { fileName: string; base64: string } | null; dailyError?: string | null; prod?: { month: string; from: string; to: string; base64: string }[]; prodError?: string | null };
      if (!j.ok || !j.base64) {
        setCardFileMsg({ tone: "error", text: j.needLogin ? "오케이포스 로그인이 필요해요. 리뷰 수집기 폴더에서 npm run login:source -- okpos 를 돌리고 Aside 창에서 로그인한 뒤 다시 눌러 주세요." : (j.message ?? "받지 못했어요.") });
        return;
      }
      const toBytes = (b64: string) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
      };
      // 일별종합을 먼저 읽는다 — 카드 미리보기 창이 뜰 때 간편결제·대조 결과가 같이 보이도록.
      setPosDaily(null);
      if (j.daily?.base64) {
        try {
          const XLSX = await import("xlsx");
          const wb = XLSX.read(toBytes(j.daily.base64), { type: "array" });
          setPosDaily(parsePosDaily(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }) as never[][]));
        } catch (e) {
          // 일별종합은 덤이라 실패해도 카드 자료는 그대로 넣는다
          console.warn("포스 일별종합을 읽지 못했어요", e instanceof PosDailyError ? e.message : e);
        }
      }
      // 메뉴별 판매 → 원가율 화면(레시피 기준 원가율). 그 달 1일부터 받은 날까지라 같은 달 자료를 통째로 바꿔 끼운다
      // (2026-12-07: 마감 때 안 받아서 11/16~12/6 이 비어 원가율 화면에 12월이 안 나왔다)
      const got: string[] = [];
      const bad: string[] = j.prodError ? [j.prodError] : [];
      for (const p of j.prod ?? []) {
        try {
          const XLSX = await import("xlsx");
          const wb = XLSX.read(toBytes(p.base64), { type: "array" });
          const parsed = parsePosAbcGrid(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }) as never[][]);
          const prev = await getStore().getSetting<PosSalesReport>(POS_KEY_PREFIX + parsed.month);
          const merged = mergePosReports(prev, parsed);
          if (merged.mode === "conflict") {
            bad.push(merged.message);
            continue;
          }
          await getStore().saveSetting(POS_KEY_PREFIX + parsed.month, merged.report);
          got.push(`${merged.report.periodStart.slice(5).replace("-", "/")}~${merged.report.periodEnd.slice(5).replace("-", "/")}`);
        } catch (e) {
          bad.push(`${p.from}~${p.to} 메뉴별 판매를 넣지 못했어요 (${e instanceof Error ? e.message : e})`);
        }
      }
      if (got.length || bad.length)
        setProdMsg({ tone: bad.length ? "warn" : "ok", text: [got.length ? `메뉴별 판매 ${got.join(", ")}를 원가율 화면에 넣었어요.` : "", ...bad].filter(Boolean).join(" ") });
      await readCardBytes(toBytes(j.base64), j.fileName ?? "카드승인현황.xls");
    } catch (e) {
      setCardFileMsg({ tone: "error", text: e instanceof CardApprovalError ? e.message : "도우미에 연결하지 못했어요. 리뷰 수집기 폴더에서 npm run helper 를 켜 주세요." });
    } finally {
      setPosBusy(false);
    }
  }

  // 토스페이카드가 어느 카드사 몫인지 여신협회 매입으로 알아낸다 (간편결제승인현황 없이).
  const payCard = useMemo(() => {
    if (!posDaily || !cardFile || cardFile.parsed.kind !== "card") return { assigned: [] as PayCardAssign[], unresolved: [] as string[] };
    const card = new Map(cardFile.parsed.days.map((d) => [d.date, d.byCard]));
    const purchase = new Map<string, Record<string, number>>();
    for (const p of cardsales?.payouts ?? []) {
      if (!p.channel) continue;
      const row = purchase.get(p.saleDate) ?? {};
      row[p.channel] = (row[p.channel] ?? 0) + p.amount;
      purchase.set(p.saleDate, row);
    }
    return assignPayCard(posDaily.days, card, purchase);
  }, [posDaily, cardFile, cardsales]);

  // 수집기가 받아 둔 주문 → 이 달 배달앱 매출. 정산을 기다리지 않는다 (주문 품목 합계).
  const fills = useMemo(() => {
    const out: { channel: string; name: string; set: DailyOrderFillSet }[] = [];
    for (const [channel, name, b] of [["baemin", "배달의민족", exp.baemin], ["coupang", "쿠팡이츠", exp.coupang]] as const) {
      const set = b ? dailyOrdersFromExport(b.orders, month) : null;
      if (set) out.push({ channel, name, set });
    }
    return out;
  }, [exp.baemin, exp.coupang, month]);
  const fillDays = useMemo(() => new Set(fills.flatMap((f) => f.set.days.map((d) => d.date))).size, [fills]);
  // 넣기 전과 달라지는 줄 — 이미 같은 값이면 누를 일이 없고, 다르면 넣기 전에 보여 준다
  const fillChanges = useMemo(
    () =>
      fills.flatMap((f) =>
        f.set.days
          .map((d) => ({ date: d.date, name: f.name, before: daily.sales.find((x) => x.date === d.date && x.channel === f.channel)?.amount ?? 0, after: d.amount }))
          .filter((c) => c.before !== c.after),
      ).sort((a, b) => a.date.localeCompare(b.date)),
    [fills, daily.sales],
  );

  // 수집기 자료로 그 날짜들의 배달앱 줄만 바꾼다 (카드·현금·근무는 그대로)
  async function applyFills() {
    const store = getStore();
    const saved = await store.listAllDailySales();
    const byDate = new Map<string, { channel: string; amount: number }[]>();
    for (const f of fills) for (const d of f.set.days) byDate.set(d.date, [...(byDate.get(d.date) ?? []), { channel: f.channel, amount: d.amount }]);
    for (const [day, rows] of [...byDate].sort((a, b) => a[0].localeCompare(b[0]))) {
      const keep = saved.filter((x) => x.date === day && !rows.some((r) => r.channel === x.channel));
      const mine: DailySale[] = rows.filter((r) => r.amount > 0).map((r) => ({ date: day, channel: r.channel, amount: r.amount }));
      await store.saveDailySales(day, [...keep, ...mine]);
    }
    setAskFill(false);
    await daily.reload();
    const meet = fills.reduce((a, f) => a + f.set.meetPay, 0);
    setDeliveryMsg({
      tone: "ok",
      text: `${fills.map((f) => f.name).join("·")} ${byDate.size}일치 주문금액을 넣었어요.${meet > 0 ? ` 만나서결제 ${won(meet)}은 안 넣었어요 — 「배민 후불카드」 칸에 따로 넣어 주세요.` : ""}`,
    });
    weather.fillMissing().catch(() => {});
  }

  // 배달앱 정산명세서 → 매출일별 주문금액. 지금은 배민 파일만.
  async function readDeliveryFile(file: File) {
    setDeliveryMsg(null);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const sheets: Record<string, never[][]> = {};
      for (const n of wb.SheetNames) sheets[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) as never[][];
      setDeliveryFile({ parsed: parseBaeminStatement(sheets), name: file.name });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDeliveryMsg({
        tone: "error",
        text: e instanceof DeliveryStatementError ? msg : /password/i.test(msg) ? "암호가 걸린 파일이에요. 바탕화면의 ‘엑셀 암호 풀기’로 암호 없는 사본을 만든 뒤 올려 주세요." : `파일을 읽지 못했어요. 배민 정산명세서(.xlsx)가 맞나요? (${msg})`,
      });
    } finally {
      if (deliveryFileRef.current) deliveryFileRef.current.value = "";
    }
  }

  // 파일의 매출일마다 그 채널 줄만 파일 값으로 바꾼다 (카드·현금·다른 배달앱은 그대로)
  async function applyDeliveryFile() {
    if (!deliveryFile) return;
    const { parsed } = deliveryFile;
    const store = getStore();
    const saved = await store.listAllDailySales();
    for (const d of parsed.days) {
      const keep = saved.filter((s) => s.date === d.date && s.channel !== parsed.channel);
      const mine: DailySale[] = d.orders > 0 ? [{ date: d.date, channel: parsed.channel, amount: d.orders }] : [];
      await store.saveDailySales(d.date, [...keep, ...mine]);
    }
    setDeliveryFile(null);
    await daily.reload();
    if (!date.startsWith(parsed.to.slice(0, 7))) setDate(parsed.to);
    setDeliveryMsg({ tone: "ok", text: `${parsed.channelName} ${parsed.from.slice(5).replace("-", "/")}~${parsed.to.slice(5).replace("-", "/")} ${parsed.days.length}일치 주문금액을 넣었어요. 아직 정산 안 된 날은 다음 달 명세서로 채워져요.` });
  }

  // 파일의 날짜마다: 그날 카드 줄은 파일 값으로 바꾸고, 현금·배달앱은 그대로 둔다
  async function applyCardFile() {
    if (!cardFile) return;
    const { parsed } = cardFile;
    const store = getStore();
    // 화면(daily.sales)에는 고른 달 것만 있다. 12월 화면에서 11/27~12/2 를 넣으면 11월 줄이 "없다"고 보여
    // 배달앱·제로페이·이체가 통째로 지워졌다 (2026-12-03, 842,000원). 저장소에서 전부 읽는다.
    const saved = await store.listAllDailySales();
    const used = new Set<string>();
    // 카드승인현황에 없는 결제수단(간편결제·제로페이)은 포스 일별종합 값으로 그 날짜만 바꾼다.
    // 일별종합이 그날을 다뤘는데 금액이 없으면 0이라는 뜻이라 줄을 지운다 — 포스가 기준이다.
    // 단, 제로페이(알리페이·위챗 해외결제)는 포스와 따로 노는 단말이라 포스에 없는 날이 대부분이다 —
    // 포스가 그날 제로페이를 적었을 때만 바꾼다. 아니면 손으로 넣은 알리페이가 지워진다 (2026-11-28 89,000원).
    const posOnly = (id: string, pd: { byChannel: Record<string, number> }) =>
      id === "card_easy" || (id === "card_zeropay" && (pd.byChannel.card_zeropay ?? 0) > 0);
    for (const d of parsed.days) {
      let merged = mergeApprovalDay(saved, d, parsed.kind);
      // 토스페이카드는 어느 카드사인지 일별종합에 없다. 카드사를 못 찾은 날엔 그 금액을 잠시 간편결제에
      // 얹어 둔다 — 그날을 통째로 건너뛰면 토스페이머니·계좌까지 빠진다 (2026-11-27 312,000원이 빠졌다).
      // 여신협회 매입이 올라와 다시 누르면 간편결제는 포스 값으로 바뀌고 토스페이카드는 카드사 몫으로 간다.
      const hit = parsed.kind === "card" ? payCard.assigned.find((a) => a.date === d.date) : undefined;
      const pd = parsed.kind === "card" ? posDaily?.days.find((x) => x.date === d.date) : undefined;
      if (pd) {
        merged = merged.filter((x) => !posOnly(x.channel, pd));
        for (const [channel, amount] of Object.entries(posOnlyFill(pd, !!hit))) {
          if (amount > 0) { merged.push({ date: d.date, channel, amount }); used.add(channel); }
        }
        // 토스페이카드는 그 카드사 몫으로. source "pos_easy" 로 둬야 다음에 카드승인현황을 다시
        // 넣어도 안 지워진다 (그 파일엔 이 금액이 없다).
        if (hit) {
          merged = merged.filter((x) => !(x.channel === hit.channel && x.source === "pos_easy"));
          merged.push({ date: d.date, channel: hit.channel, amount: hit.amount, source: "pos_easy" });
          used.add(hit.channel);
        }
      }
      for (const c of merged) if (d.byCard[c.channel]) used.add(c.channel);
      await store.saveDailySales(d.date, merged);
    }
    for (const id of used) {
      const preset = CARD_PRESETS.find((p) => p.id === id);
      if (preset) await ensureCardChannel(preset);
    }
    const easyTotal =
      parsed.kind === "card"
        ? (posDaily?.days ?? []).reduce((a, d) => a + Object.values(posOnlyFill(d, payCard.assigned.some((x) => x.date === d.date))).reduce((b, x) => b + x, 0), 0)
        : 0;
    setCardFile(null);
    setPosDaily(null);
    await daily.reload();
    if (!date.startsWith(parsed.from.slice(0, 7))) setDate(parsed.to);
    setCardFileMsg({
      tone: "ok",
      text:
        parsed.kind === "easy"
          ? `${parsed.from.slice(5).replace("-", "/")}~${parsed.to.slice(5).replace("-", "/")} ${parsed.days.length}일치 간편결제 매출을 넣었어요. 토스페이카드는 카드사 매출에 더했고, 토스페이머니·계좌는 간편결제로 넣었어요.`
          : `${parsed.from.slice(5).replace("-", "/")}~${parsed.to.slice(5).replace("-", "/")} ${parsed.days.length}일치 카드 매출을 넣었어요.${easyTotal > 0 ? ` 포스 일별종합에 있던 간편결제 ${won(easyTotal)}도 같이 넣었어요.` : ""} 현금·배달앱은 날마다 따로 넣어 주세요.`,
    });
    weather.fillMissing().catch(() => {});
  }

  // 카드사를 처음 쓰면 채널(카드) + 정산 규칙(+2영업일) + 통장 입금 분류 규칙을 같이 만든다
  async function ensureCardChannel(preset: (typeof CARD_PRESETS)[number]) {
    const store = getStore();
    // 화면 상태가 아니라 저장소에서 읽는다 — 같은 저장에서 카드사를 여러 개 만들 때 앞의 것을 덮어쓰지 않도록
    const channels = (await store.getSetting<Channel[]>(CHANNELS_KEY)) ?? daily.channels;
    if (!channels.some((c) => c.id === preset.id && c.active)) {
      const next = channels.some((c) => c.id === preset.id)
        ? channels.map((c) => (c.id === preset.id ? { ...c, active: true } : c))
        : [...channels, { id: preset.id, name: preset.name, kind: "card" as const, active: true }];
      await store.saveSetting(CHANNELS_KEY, next.map((c) => (c.id === "hall_card" ? { ...c, name: "기타 카드" } : c)));
    }
    const rules = (await store.getSetting<SettlementRule[]>(SETTLEMENT_RULES_KEY)) ?? [];
    if (!rules.some((r) => r.channel === preset.id)) await store.saveSetting(SETTLEMENT_RULES_KEY, [...rules, { channel: preset.id, mode: "days", days: CARD_RULE_DAYS[preset.id] ?? DEFAULT_CARD_DAYS, weekday: 0 }]);
    const bankRules = await store.listRules();
    for (const k of preset.keywords) {
      if (!bankRules.some((r) => r.keyword === k && r.direction === "in")) {
        await store.saveRule({ id: newId(), keyword: k, direction: "in", major: "수입", minor: "매출액", channel: preset.id, ambiguous: false });
      }
    }
  }

  // 시연용: 가짜 직원 3명 + 9/1~9/17 일별 매출·근무를 한 번에 넣는다
  async function loadSample() {
    const m = await loadSampleData();
    setMonth(m);
    setDate(`${m}-17`);
    await daily.reload();
  }

  return (
    <>
      <section className="card space-y-3">
        <div className="flex items-center justify-between">
          <button className="btn-ghost px-2.5 py-1.5" aria-label="전날" onClick={() => setDate(shiftDate(date, -1))}>
            ◀
          </button>
          <div className="text-center">
            <input aria-label="날짜" type="date" className="num bg-transparent text-center text-base font-bold outline-none" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <p className="text-xs text-stone-500">
              {dow}요일 · {date === today ? "오늘" : existing.entered ? "입력됨" : "아직 안 넣음"}
              {todayWeather && (
                <span className="num ml-1">
                  · {KIND_ICON[todayWeather.kind]} {todayWeather.kind} {todayWeather.tempMin}~{todayWeather.tempMax}℃
                </span>
              )}
            </p>
          </div>
          <button className="btn-ghost px-2.5 py-1.5" aria-label="다음날" disabled={date >= today} onClick={() => setDate(shiftDate(date, 1))}>
            ▶
          </button>
        </div>

        <button className="w-full text-left text-xs text-sky-800" onClick={() => setHelp((v) => !v)}>
          {help ? "▲" : "?"} 마감할 때 1분, 어디서 숫자를 가져오나
        </button>
        {help && (
          <div className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-950 ring-1 ring-sky-200">
            <ul className="list-disc space-y-0.5 pl-4">
              <li>
                <b>홀 카드·현금</b> — 포스 <b>마감정산서</b>의 “결제수단별 매출내역”: 신용카드 → 카드, 일반현금+현금영수증 → 홀 현금, 간편결제 → 간편결제(카드사별로 나눴을 때). 할인을 뺀 <b>실매출</b> 기준이에요
              </li>
              <li>
                <b>카드사별로 나눴으면</b> — 마감정산서 맨 아래 “카드사별 매출내역”의 숫자를 카드사 칸에 그대로. 합계가 “카드매출”과 맞으면 돼요
              </li>
              <li>
                <b>배달앱</b> — 각 앱 사장님 앱의 오늘 주문금액(손님 결제 금액, 수수료 빼기 전). 밤 수집기를 돌리고 올리기 탭에 내보내기 파일을 넣었으면 <b>「배달앱 매출 넣기」</b>로 한 달치를 한 번에 넣을 수 있어요 — 정산이 올라오기 전의 날도 들어와요
              </li>
              <li>
                <b>알바</b> — 별칭을 고르고 <b>출근·퇴근 시각</b>을 24시간제로 넣으면 근무시간이 계산돼요(예: 18:00~22:30 → 4.5h, 저녁 6시는 18, 자정을 넘기면 다음날로). 숫자만 쳐도 돼요(1830 → 18:30). 시급은 아래 “직원·채널 설정”에서 한 번만 등록
              </li>
            </ul>
            <p className="mt-1">빠뜨린 날은 아래 달력의 회색 날짜를 눌러 나중에 채우면 돼요.</p>
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-semibold text-stone-500">매출 (주문일 기준)</p>
          <div className="mb-2 rounded-xl bg-stone-50 p-2">
            <p className="mb-1 text-xs font-semibold text-stone-500">카드 <span className="font-normal">— 카드사를 고르고 옆에 금액. 마감정산서 “카드사별 매출내역”대로</span></p>
            <div className="space-y-2">
              {cardRows.map((r, i) => (
                <div key={i} className="grid grid-cols-[1fr_8rem_2.5rem] items-center gap-2">
                  <select aria-label={`카드 ${i + 1} 카드사`} className="field" value={r.channel} onChange={(e) => { setCardRows((rs) => rs.map((x, j) => (j === i ? { ...x, channel: e.target.value } : x))); setSaved(false); }}>
                    <option value="hall_card">카드 전체 / 기타</option>
                    {CARD_PRESETS.map((p) => (
                      <option key={p.id} value={p.id} disabled={cardRows.some((x, j) => j !== i && x.channel === p.id)}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <MoneyInput label={`${cardLabel(r.channel)} 매출`} value={r.amount} onChange={(n) => { setCardRows((rs) => rs.map((x, j) => (j === i ? { ...x, amount: n ?? 0 } : x))); setSaved(false); }} />
                  <button className="btn-ghost px-2 py-1 text-xs" aria-label="카드 줄 지우기" disabled={cardRows.length === 1} onClick={() => setCardRows((rs) => rs.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
              ))}
              <button
                className="btn-ghost w-full"
                disabled={cardRows.length >= CARD_PRESETS.length + 1}
                onClick={() => setCardRows((rs) => [...rs, { channel: CARD_PRESETS.find((p) => !rs.some((x) => x.channel === p.id))?.id ?? "hall_card", amount: 0 }])}
              >
                + 카드사 추가
              </button>
            </div>
            <p className="num mt-1 text-right text-xs text-stone-600">
              카드 합계 <b>{won(cardTotal)}</b>
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-stone-200 pt-2">
              <p className="text-xs text-stone-500">여러 날을 한 번에: 포스 ASP → 매출관리 → 승인현황의 카드승인현황·간편결제승인현황 엑셀 (둘 다 올리세요)</p>
              <input ref={cardFileRef} type="file" accept=".xls,.xlsx" aria-label="포스 카드승인현황 엑셀" className="hidden" onChange={(e) => e.target.files?.[0] && readCardFile(e.target.files[0])} />
              {/* 도우미(같은 PC)가 받아 오는 기능 — 전체판에만 */}
              {!isBasic() && (
                <button className="btn-primary px-3 py-1.5 text-xs" disabled={posBusy} onClick={() => void fetchFromPos()}>
                  {posBusy ? "오케이포스에서 받는 중… (20초쯤)" : "오케이포스에서 바로 가져오기 (오늘까지 7일)"}
                </button>
              )}
              <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => cardFileRef.current?.click()}>
                카드·간편결제 승인현황 올리기
              </button>
            </div>
            {cardFileMsg && (
              <div className="mt-2">
                <Notice tone={cardFileMsg.tone}>{cardFileMsg.text}</Notice>
              </div>
            )}
            {prodMsg && (
              <div className="mt-2">
                <Notice tone={prodMsg.tone}>{prodMsg.text}</Notice>
              </div>
            )}
          </div>
          {(
            [
              { title: "현금", list: groups.cash, total: groups.cashTotal, showTotal: false },
              { title: "계좌이체 (손님이 통장으로 보낸 것)", list: groups.transfer, total: groups.transferTotal, showTotal: false },
              { title: "배달앱", list: groups.delivery, total: groups.deliveryTotal, showTotal: groups.delivery.length > 1 },
            ] as const
          ).map((g) =>
            g.list.length === 0 ? null : (
              <div key={g.title} className="mb-2 rounded-xl bg-stone-50 p-2">
                <p className="mb-1 text-xs font-semibold text-stone-500">{g.title}</p>
                <div className="grid grid-cols-2 gap-2">
                  {g.list.map((c) => (
                    <label key={c.id} className="space-y-1 text-xs text-stone-500">
                      {c.name}
                      <MoneyInput label={`${c.name} 매출`} value={amounts[c.id] ?? 0} onChange={(n) => { setAmounts((a) => ({ ...a, [c.id]: n ?? 0 })); setSaved(false); }} />
                    </label>
                  ))}
                </div>
                {g.showTotal && (
                  <p className="num mt-1 text-right text-xs text-stone-600">
                    {g.title} 합계 <b>{won(g.total)}</b>
                  </p>
                )}
                {g.title === "배달앱" && (
                  <>
                    {fills.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-stone-200 pt-2">
                        <p className="text-xs text-stone-500">
                          밤 수집기가 받아 둔 주문에서 <b className="num">{fillDays}일</b>치
                          {fillChanges.length === 0 ? <span className="text-stone-400"> · 이미 다 넣었어요</span> : <span className="num"> · 바뀔 줄 {fillChanges.length}개</span>}
                        </p>
                        <button className="btn-ghost px-3 py-1.5 text-xs" disabled={fillChanges.length === 0} onClick={() => setAskFill(true)}>
                          {monthLabel(month)} 배달앱 매출 넣기
                        </button>
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-stone-200 pt-2">
                      <p className="text-xs text-stone-500">여러 날을 한 번에: 배민 사장님 사이트 → 정산 → 정산명세서(암호 푼 것)</p>
                      <input ref={deliveryFileRef} type="file" accept=".xlsx,.xls" aria-label="배달앱 정산명세서 엑셀" className="hidden" onChange={(e) => e.target.files?.[0] && readDeliveryFile(e.target.files[0])} />
                      <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => deliveryFileRef.current?.click()}>
                        배민 정산명세서 올리기
                      </button>
                    </div>
                    {deliveryMsg && (
                      <div className="mt-2">
                        <Notice tone={deliveryMsg.tone}>{deliveryMsg.text}</Notice>
                      </div>
                    )}
                  </>
                )}
              </div>
            ),
          )}
          <p className="num mt-1 text-right text-sm">
            오늘 매출 <b>{won(dayTotal)}</b>
            <span className="ml-2 text-xs text-stone-500">(카드 {num(cardTotal)} · 현금 {num(groups.cashTotal)}{groups.transferTotal > 0 ? ` · 이체 ${num(groups.transferTotal)}` : ""} · 배달 {num(groups.deliveryTotal)})</span>
          </p>
        </div>

        <div>
          <div className="mb-1 flex items-baseline justify-between">
            <p className="text-xs font-semibold text-stone-500">시급제 근무</p>
            <button className="text-xs text-orange-700" onClick={() => setShowSettings(true)}>
              직원·채널 설정
            </button>
          </div>
          {activeStaff.length === 0 && <Notice tone="info">직원 별칭과 시급을 먼저 등록해 주세요 (실명은 넣지 마세요).</Notice>}
          <div className="space-y-2">
            {rows.length > 0 && (
              <div className="grid grid-cols-[1fr_4rem_4rem_3rem_1.5rem] gap-1.5 px-1 text-[11px] text-stone-400">
                <span>직원</span>
                <span>출근</span>
                <span>퇴근</span>
                <span className="text-right">시간</span>
                <span />
              </div>
            )}
            {rows.map((r, i) => {
              const patchRow = (p: Partial<typeof r>) =>
                setRows((rs) =>
                  rs.map((x, j) => {
                    if (j !== i) return x;
                    const next = { ...x, ...p };
                    if (next.start && next.end) next.hours = hoursBetween(next.start, next.end);
                    else if ("start" in p || "end" in p) next.hours = 0; // 시각을 지우면 자동 계산값도 지운다
                    return next;
                  }),
                );
              return (
                <div key={i} className="grid grid-cols-[1fr_4rem_4rem_3rem_1.5rem] items-center gap-1.5">
                  <select aria-label={`근무 ${i + 1} 직원`} className="field" value={r.staffId} onChange={(e) => patchRow({ staffId: e.target.value })}>
                    <option value="">직원 고르기</option>
                    {activeStaff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.alias}
                      </option>
                    ))}
                    {/* 그만둔 직원의 지난 근무도 이름이 보이게 (목록에 없으면 "직원 고르기"로 비어 보인다) */}
                    {past.filter((s) => s.id === r.staffId).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.alias} (지난 직원)
                      </option>
                    ))}
                  </select>
                  <TimeField label={`근무 ${i + 1} 출근`} value={r.start} onChange={(v) => patchRow({ start: v })} />
                  <TimeField label={`근무 ${i + 1} 퇴근`} value={r.end} onChange={(v) => patchRow({ end: v })} />
                  {r.start && r.end ? (
                    <span className="num text-right text-sm font-bold text-orange-700">{r.hours}h</span>
                  ) : (
                    <input aria-label={`근무 ${i + 1} 시간`} inputMode="decimal" className="field num px-1 text-right" placeholder="시간" value={r.hours || ""} onChange={(e) => patchRow({ hours: Number(e.target.value.replace(/[^\d.]/g, "")) || 0 })} />
                  )}
                  <button className="btn-ghost px-1 py-1 text-xs" aria-label="근무 줄 지우기" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </div>
              );
            })}
            <button
              className="btn-ghost w-full"
              disabled={activeStaff.length === 0}
              onClick={() =>
                setRows((rs) => {
                  const staffId = activeStaff.find((s) => !rs.some((r) => r.staffId === s.id))?.id ?? "";
                  const last = [...daily.shifts].filter((x) => x.staffId === staffId && x.start && x.end).sort((a, b) => b.date.localeCompare(a.date))[0];
                  const start = last?.start ?? "";
                  const end = last?.end ?? "";
                  return [...rs, { staffId, start, end, hours: start && end ? hoursBetween(start, end) : 0 }];
                })
              }
            >
              + 근무 추가
            </button>
          </div>
          {rows.length > 0 && (
            <p className="num mt-1 text-right text-sm">
              어림 인건비 <b>{won(dayLabor)}</b> · 인건비율 <b>{pctText(dayTotal > 0 ? Math.round((dayLabor / dayTotal) * 1000) / 10 : null)}</b>
            </p>
          )}
          {week.some((w) => w.warn) && (
            <Notice tone="warn">
              이번 주 근무시간 확인 필요: {week.filter((w) => w.warn).map((w) => `${w.alias} ${w.hours}시간`).join(", ")} — 주 15시간을 넘으면 주휴수당이 생길 수 있어요. 판단은 사장님·노무사와.
            </Notice>
          )}
        </div>

        {issues.filter((i) => i.level === "error").map((i) => (
          <Notice key={i.message} tone="error">
            {i.message}
          </Notice>
        ))}
        {saved && <Notice tone="ok">저장했어요.</Notice>}
        <button className="btn-primary w-full" onClick={trySave}>
          {existing.entered ? "고쳐서 저장" : "오늘 마감 저장"}
        </button>
      </section>

      <section className="card space-y-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-bold">{monthLabel(month)}</h2>
          <span className="text-xs text-stone-500">
            {summary.enteredDays}일 입력{summary.missingDays.length > 0 && ` · 빈 날 ${summary.missingDays.length}`}
          </span>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {DOW.map((d) => (
            <div key={d} className="text-stone-400">
              {d}
            </div>
          ))}
          {Array.from({ length: (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7 }).map((_, i) => (
            <div key={`pad${i}`} />
          ))}
          {daysInMonth(month).map((d) => {
            const t = summary.days.find((x) => x.date === d)!;
            const future = d > today;
            const cls = d === date ? "ring-2 ring-orange-500 " : "";
            const bg = t.entered ? "bg-emerald-100 text-emerald-900" : future ? "text-stone-300" : "bg-stone-100 text-stone-500";
            return (
              <button key={d} aria-label={d} disabled={future} className={`${cls}${bg} num rounded-lg py-1.5`} onClick={() => setDate(d)}>
                {Number(d.slice(8))}
              </button>
            );
          })}
        </div>
        {summary.enteredDays === 0 && (
          <button className="btn-ghost w-full" onClick={loadSample}>
            가짜 예시 자료 넣기 ({SAMPLE_LABEL})
          </button>
        )}
        <div className="num grid grid-cols-3 gap-2 pt-1 text-center text-sm">
          <div>
            <p className="text-xs text-stone-500">누적 매출</p>
            <p className="font-bold">{num(summary.sales)}</p>
          </div>
          <div>
            <p className="text-xs text-stone-500">하루 평균</p>
            <p className="font-bold">{summary.avgDailySales === null ? "–" : num(summary.avgDailySales)}</p>
          </div>
          <div>
            <p className="text-xs text-stone-500">인건비율</p>
            <p className="font-bold">{pctText(summary.laborRate)}</p>
          </div>
        </div>
        {staffMonth.some((s) => s.hours > 0) && (
          <div className="mt-3 rounded-2xl border border-stone-200 bg-white">
            <div className="flex items-baseline justify-between rounded-t-2xl bg-stone-50 px-3 py-2">
              <p className="text-sm font-bold">근무자별 이 달 합계</p>
              <p className="text-xs text-stone-500">시간 × 시급 어림 · 주휴·수당 제외</p>
            </div>
            <ul className="divide-y divide-stone-100 px-3">
              {(() => {
                const rows = staffMonth.filter((s) => s.hours > 0);
                const max = Math.max(...rows.map((s) => s.labor), 1);
                const total = rows.reduce((a, s) => a + s.labor, 0);
                return rows.map((s) => (
                  <li key={s.staffId} className="py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-base font-bold">{s.alias}</span>
                      <span className="flex items-baseline gap-2">
                        <button
                          className="whitespace-nowrap text-xs font-semibold text-orange-700 underline hover:text-orange-800"
                          onClick={() => void copyPayslip(s.staffId, buildPayslip({ month, alias: s.alias, days: s.days, hours: s.hours, wage: s.wage, labor: s.labor, payDay: payDays[0] ?? null }))}
                        >
                          {copiedStaff === s.staffId ? "복사했어요" : "카톡 글 복사"}
                        </button>
                        <span className="num text-base font-bold text-orange-700">{won(s.labor)}</span>
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-stone-100">
                      <div className="h-full rounded-full bg-orange-400" style={{ width: `${Math.round((s.labor / max) * 100)}%` }} />
                    </div>
                    <p className="num mt-1 flex flex-wrap gap-x-3 text-xs text-stone-600">
                      <span>
                        <b>{s.days}</b>일 근무
                      </span>
                      <span>
                        <b>{s.hours}</b>시간
                      </span>
                      <span>시급 {num(s.wage)}</span>
                      <span className="text-stone-400">{total > 0 ? Math.round((s.labor / total) * 100) : 0}%</span>
                    </p>
                  </li>
                ));
              })()}
            </ul>
            <div className="flex items-baseline justify-between rounded-b-2xl bg-orange-50 px-3 py-2.5">
              <div className="num text-xs text-stone-600">
                합계 <b>{[...new Set(daily.shifts.filter((x) => x.date.startsWith(month)).map((x) => x.date))].length}</b>일 · <b>{Math.round(staffMonth.reduce((a, s) => a + s.hours, 0) * 10) / 10}</b>시간 · {staffMonth.filter((s) => s.hours > 0).length}명
              </div>
              <span className="num text-lg font-bold text-orange-800">{won(staffMonth.reduce((a, s) => a + s.labor, 0))}</span>
            </div>
          </div>
        )}
      </section>

      <Link href="/weather" className="card block space-y-1">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">날씨 × 매출</h2>
          <span className="text-xs font-semibold text-orange-700">자세히 →</span>
        </div>
        {weather.analysis.days === 0 ? (
          <p className="text-sm text-stone-500">매출을 넣으면 그날 날씨가 자동으로 붙고, 비 오는 날 배달이 얼마나 느는지 보여 줘요.</p>
        ) : (
          <p className="num text-sm text-stone-700">
            {weather.analysis.rainEffect.delivery !== null ? (
              <>
                비 오는 날 배달 <b>{weather.analysis.rainEffect.delivery > 0 ? "+" : ""}{weather.analysis.rainEffect.delivery}%</b>, 홀 <b>{(weather.analysis.rainEffect.hall ?? 0) > 0 ? "+" : ""}{weather.analysis.rainEffect.hall ?? "–"}%</b> (맑은 날 대비 · {weather.analysis.days}일 기준)
              </>
            ) : (
              <>날씨와 매출이 같이 있는 날 {weather.analysis.days}일. 비 오는 날이 쌓이면 비교가 나와요.</>
            )}
          </p>
        )}
        {weather.forecast.length > 0 && (
          <p className="num text-xs text-stone-500">
            {weather.forecast.slice(0, 3).map((f) => {
              const e = expectedSales(weather.analysis, f.date, f.kind);
              return `${f.date.slice(5)} ${KIND_ICON[f.kind]}${e ? " " + num(e.amount) : ""}`;
            }).join(" · ")}
          </p>
        )}
      </Link>

      {showSettings && <SettingsDialog daily={daily} onClose={() => setShowSettings(false)} />}
      {payslipText && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="급여 안내 글">
          <div className="card w-full max-w-md space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">카톡에 붙여넣을 글</h2>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setPayslipText(null)}>
                닫기
              </button>
            </div>
            <p className="text-xs text-stone-600">이 브라우저가 자동 복사를 막고 있어요. 아래 글을 끌어서 복사해 주세요.</p>
            <textarea aria-label="급여 안내 글" className="field h-48 w-full font-mono text-xs" readOnly value={payslipText} onFocus={(e) => e.currentTarget.select()} />
          </div>
        </div>
      )}

      {askFill && (
        <ConfirmDialog title="수집기 자료로 배달앱 매출 넣기 — 이대로 할까요?" confirmLabel={`${fillDays}일치 넣기`} onConfirm={applyFills} onCancel={() => setAskFill(false)}>
          {fills.map((f) => (
            <div key={f.channel} className="num mb-2 text-sm">
              <b>{f.name}</b> {f.set.from.slice(5).replace("-", "/")}~{f.set.to.slice(5).replace("-", "/")} · {f.set.days.length}일 · 주문 {num(f.set.count)}건 · <b>{won(f.set.total)}</b>
              {f.set.unsettled > 0 && <span className="text-stone-500"> (그중 정산 전 {num(f.set.unsettled)}건 — 매출은 이미 셌어요)</span>}
              {f.set.meetPay > 0 && <p className="text-xs text-stone-500">만나서결제로 손님이 낸 {won(f.set.meetPay)}(주문금액 + 가게배달팁)은 문 앞에서 받은 돈이라 여기 안 넣어요. 카드로 받았으면 「배민 후불카드」, 현금으로 받았으면 「배민 후불현금」 칸에 따로 넣어 주세요.</p>}
              {f.set.skipped.length > 0 && <p className="text-xs text-stone-500">{f.set.skipped.length}일은 건너뛰어요 — 수집기 파일이 오래돼서 정산 전 주문금액이 없어요. 수집기를 다시 돌리면 들어와요.</p>}
            </div>
          ))}
          {fillChanges.length > 0 && (
            <div className="rounded-xl bg-stone-50 p-2">
              <p className="mb-1 text-xs font-semibold text-stone-500">지금 들어 있는 값과 다른 날 {fillChanges.length}개 — 이 줄만 바뀌어요</p>
              <table className="num w-full text-xs">
                <tbody className="divide-y divide-stone-200">
                  {fillChanges.map((c) => (
                    <tr key={`${c.date}-${c.name}`}>
                      <td className="py-0.5">{c.date.slice(5).replace("-", "/")} {c.name}</td>
                      <td className="py-0.5 text-right text-stone-500 line-through">{won(c.before)}</td>
                      <td className="w-4 py-0.5 text-center text-stone-400">→</td>
                      <td className="py-0.5 text-right font-bold">{won(c.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-stone-500">이 날짜들의 배달앱 주문금액만 바뀌어요. 카드·현금·근무는 그대로예요. 손으로 넣어 둔 값이 있으면 수집기 값으로 바뀌어요.</p>
          <p className="text-xs text-stone-500">주문 품목 합계로 센 금액이에요 — 정산이 올라오기 전에도 그날 매출을 알 수 있어요. 정산이 끝난 날과 대조해 보니 차이가 없었어요.</p>
        </ConfirmDialog>
      )}
      {deliveryFile && (
        <ConfirmDialog title={`${deliveryFile.parsed.channelName} 정산명세서 — 이대로 넣을까요?`} confirmLabel={`${deliveryFile.parsed.days.length}일치 넣기`} onConfirm={applyDeliveryFile} onCancel={() => setDeliveryFile(null)}>
          <p>
            매출일 <b>{deliveryFile.parsed.from}</b> ~ <b>{deliveryFile.parsed.to}</b> · {deliveryFile.parsed.days.length}일
          </p>
          <p className="num">
            앱 결제 주문금액 <b>{won(deliveryFile.parsed.orders)}</b> · 입금 완료 {won(deliveryFile.parsed.deposit)}
            {deliveryFile.parsed.feeRate !== null && <span className="text-stone-500"> · 입금 완료분 수수료율 {pctText(deliveryFile.parsed.feeRate)}</span>}
          </p>
          {deliveryFile.parsed.meetPay > 0 && <p className="num text-xs text-stone-500">만나서결제 {won(deliveryFile.parsed.meetPay)}는 가게에서 카드·현금으로 받은 돈이라 포스 매출에 이미 있어요. 배민 매출엔 안 넣어요.</p>}
          <p className="text-xs text-stone-500">이 날짜들의 {deliveryFile.parsed.channelName} 주문금액만 파일 값으로 바뀌어요. 카드·현금·다른 배달앱·근무는 그대로예요. 통장 입금과 짝 맞추기는 정산 탭에서 규칙(매출일 + 3영업일)으로 해요.</p>
        </ConfirmDialog>
      )}
      {cardFile && (
        <ConfirmDialog title={`${cardFile.parsed.kind === "easy" ? "간편결제승인현황" : "카드승인현황"} 파일 — 이대로 넣을까요?`} confirmLabel={`${cardFile.parsed.days.length}일치 넣기`} onConfirm={applyCardFile} onCancel={() => { setCardFile(null); setPosDaily(null); }}>
          {cardFile.parsed.kind === "easy" && <Notice tone="info">토스페이카드는 돈이 카드사에서 들어오니 그 카드사 매출에 더하고, 토스페이머니·토스페이계좌만 간편결제로 넣어요. 카드승인현황을 먼저 올리고 이 파일을 올려도, 반대로 해도 돼요.</Notice>}
          <p>
            <b>{cardFile.parsed.from}</b> ~ <b>{cardFile.parsed.to}</b> · {cardFile.parsed.days.length}일 · 승인 {num(cardFile.parsed.days.reduce((a, d) => a + d.count, 0))}건
          </p>
          <p className="num">
            카드 합계 <b>{won(cardFile.parsed.total)}</b>
            {cardFile.parsed.sheetTotal !== null && cardFile.parsed.sheetTotal !== cardFile.parsed.total && <span className="text-stone-500"> (파일 합계 줄 {won(cardFile.parsed.sheetTotal)} — 취소 건 차이)</span>}
          </p>
          <ul className="num grid grid-cols-2 gap-x-3 text-xs text-stone-600">
            {Object.entries(cardFile.parsed.byCard)
              .sort((a, b) => b[1] - a[1])
              .map(([id, amt]) => (
                <li key={id} className="flex justify-between">
                  <span>{cardLabel(id)}</span>
                  <span>{won(amt)}</span>
                </li>
              ))}
          </ul>
          {cardFile.parsed.unknownIssuers.length > 0 && <Notice tone="warn">카드사 목록에 없는 매입사 “{cardFile.parsed.unknownIssuers.join(", ")}”는 ‘카드 전체 / 기타’로 넣어요.</Notice>}
          {cardFile.parsed.kind === "card" && posDaily && (() => {
            const fillable = posDaily.days.map((d) => ({ date: d.date, byChannel: posOnlyFill(d, payCard.assigned.some((a) => a.date === d.date)) }));
            const easy = Object.entries(
              fillable.reduce<Record<string, number>>((acc, d) => {
                for (const [ch, amt] of Object.entries(d.byChannel)) acc[ch] = (acc[ch] ?? 0) + amt;
                return acc;
              }, {}),
            ).filter(([, amt]) => amt > 0);
            const gaps = posCardGaps(posDaily, new Map(cardFile.parsed.days.map((d) => [d.date, Object.values(d.byCard).reduce((a, x) => a + x, 0)])));
            return (
              <div className="space-y-2 rounded-xl bg-stone-50 p-2">
                <p className="text-xs font-semibold text-stone-500">포스 일별종합도 같이 받았어요 — 카드승인현황에 없는 것</p>
                {easy.length === 0 ? (
                  <p className="num text-xs text-stone-500">이 기간엔 간편결제가 없었어요.</p>
                ) : (
                  <>
                    {easy.map(([id, amt]) => (
                      <p key={id} className="num text-sm">
                        <b>{cardLabel(id)}</b> {won(amt)} <span className="text-xs text-stone-500">— 이것도 같이 넣어요</span>
                      </p>
                    ))}
                    <ul className="num grid grid-cols-2 gap-x-3 text-xs text-stone-600">
                      {fillable.filter((d) => Object.values(d.byChannel).some((x) => x > 0)).map((d) => (
                        <li key={d.date} className="flex justify-between">
                          <span>{d.date.slice(5).replace("-", "/")}</span>
                          <span>{won(Object.values(d.byChannel).reduce((a, x) => a + x, 0))}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {payCard.assigned.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-stone-500">토스페이카드 — 여신협회 매입으로 카드사를 찾았어요</p>
                    {payCard.assigned.map((a) => (
                      <p key={a.date} className="num text-sm">
                        {a.date.slice(5).replace("-", "/")} <b>{cardLabel(a.channel)}</b> {won(a.amount)}{" "}
                        <span className="text-xs text-stone-500">— 손님은 토스로 냈지만 돈은 이 카드사 입금에 섞여 들어와요</span>
                      </p>
                    ))}
                  </div>
                )}
                {payCard.unresolved.length > 0 && (
                  <Notice tone="warn">
                    토스페이<b>카드</b>가 있는데 어느 카드사인지 못 찾은 날이 있어요 ({payCard.unresolved.map((d) => d.slice(5).replace("-", "/")).join(", ")}). 여신협회 매입이 아직 안 올라왔거나 들어맞는 카드사가 여럿이에요. <b>그 금액은 잠시 간편결제에 얹어 둬요</b>(매출 합계는 포스와 같아요) — 정산 탭에서 여신협회 매입을 받은 뒤 다시 누르면 카드사로 옮겨져요.
                  </Notice>
                )}
                {gaps.length === 0 ? (
                  <p className="num text-xs text-emerald-700">날마다 카드 합계가 포스 신용카드와 똑같아요 — 빠진 승인은 없어요.</p>
                ) : (
                  <Notice tone="warn">
                    카드 합계가 포스 신용카드와 다른 날이 있어요 —{" "}
                    {gaps.map((g) => `${g.date.slice(5).replace("-", "/")} 포스 ${won(g.pos)} / 파일 ${won(g.file)}`).join(", ")}. 넣기 전에 포스에서 한 번 더 보세요.
                  </Notice>
                )}
              </div>
            );
          })()}
          <p className="text-xs text-stone-500">이 날짜들의 카드 매출은 파일 값으로 바뀌어요. 현금·배달앱·근무는 그대로예요. 자정 넘어 결제한 것도 영업일자대로 전날에 붙어요.</p>
        </ConfirmDialog>
      )}
      {asking === "check" && (
        <ConfirmDialog title="숫자를 한 번 더 확인해 주세요" confirmLabel="맞아요, 저장" onConfirm={save} onCancel={() => setAsking(null)}>
          {issues.map((i) => (
            <p key={i.message}>• {i.message}</p>
          ))}
        </ConfirmDialog>
      )}
      {asking === "overwrite" && (
        <ConfirmDialog title="이미 넣은 날이에요" confirmLabel="덮어쓰기" onConfirm={save} onCancel={() => setAsking(null)}>
          <p>
            {date}에 저장된 매출 {won(existing.sales)}을(를) {won(dayTotal)}으로 바꿀까요?
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

// 직원(별칭·시급)과 채널 목록 설정
function SettingsDialog({ daily, onClose }: { daily: ReturnType<typeof useDaily>; onClose: () => void }) {
  const [alias, setAlias] = useState("");
  const [wage, setWage] = useState(0);
  const [channels, setChannels] = useState<Channel[]>(daily.channels);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<ChannelKind>("card");
  const [fixed, setFixed] = useState<FixedLabor>(EMPTY_FIXED_LABOR);
  const [fixedSaved, setFixedSaved] = useState<FixedLabor>(EMPTY_FIXED_LABOR);
  useEffect(() => {
    getStore()
      .getSetting<FixedLabor>(FIXED_LABOR_KEY)
      .then((v) => {
        if (v) {
          setFixed(v);
          setFixedSaved(v);
        }
      })
      .catch(() => {});
  }, []);
  async function saveFixed() {
    await getStore().saveSetting(FIXED_LABOR_KEY, fixed);
    setFixedSaved(fixed);
  }

  async function addStaff() {
    if (!alias.trim() || wage <= 0) return;
    await getStore().saveStaff({ id: newId(), alias: alias.trim(), wage, active: true });
    setAlias("");
    setWage(0);
    await daily.reload();
  }
  async function toggleStaff(s: Staff) {
    await getStore().saveStaff({ ...s, active: !s.active });
    await daily.reload();
  }
  async function saveChannels(next: Channel[]) {
    // 화면을 먼저 바꾸되, 저장에 실패하면 되돌린다 (저장된 것처럼 보이면 안 되니까)
    const prev = channels;
    setChannels(next);
    try {
      await getStore().saveSetting(CHANNELS_KEY, next);
    } catch (e) {
      setChannels(prev);
      throw e;
    }
    await daily.reload();
  }


  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="직원·채널 설정">
      <div className="card max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">직원·채널 설정</h2>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onClose}>
            닫기
          </button>
        </div>

        <section className="space-y-2">
          <p className="text-sm font-semibold">시급제 직원 (별칭만, 실명 금지)</p>
          <ul className="divide-y divide-stone-100 text-sm">
            {daily.staff.map((s) => (
              <li key={s.id} className="flex items-center justify-between py-1.5">
                <span className={s.active ? "" : "text-stone-400 line-through"}>
                  {s.alias} <span className="num text-xs text-stone-500">시급 {num(s.wage)}</span>
                </span>
                <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toggleStaff(s)}>
                  {s.active ? "그만둠" : "다시 활성"}
                </button>
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-[1fr_7rem_4rem] gap-2">
            <input aria-label="별칭" className="field" placeholder="별칭 (예: 홀A)" value={alias} onChange={(e) => setAlias(e.target.value)} />
            <MoneyInput label="시급" value={wage} onChange={(n) => setWage(n ?? 0)} placeholder="시급" />
            <button className="btn-primary px-2" disabled={!alias.trim() || wage <= 0} onClick={addStaff}>
              추가
            </button>
          </div>
        </section>

        <section className="space-y-2">
          <p className="text-sm font-semibold">월 고정 인건비 <span className="text-xs font-normal text-stone-500">손익 어림용</span></p>
          <p className="text-xs text-stone-500">급여는 다음 달에 나가서 이번 달 손익엔 아직 없어요. 그동안 손익 탭 노무관리비를 “알바 근무 × 시급 + 아래 금액”으로 임시 채워요. 급여가 통장에서 나가면 실제 금액으로 바뀌어요.</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs text-stone-500">
              월급제 급여 합계 (주방 등)
              <MoneyInput label="월급제 급여 합계" value={fixed.salary} onChange={(n) => setFixed({ ...fixed, salary: n ?? 0 })} />
            </label>
            <label className="space-y-1 text-xs text-stone-500">
              4대보험 사업주 부담 (월)
              <MoneyInput label="4대보험 사업주 부담" value={fixed.insurance} onChange={(n) => setFixed({ ...fixed, insurance: n ?? 0 })} />
            </label>
          </div>
          <button className="btn-primary w-full py-1.5 text-xs" disabled={fixed.salary === fixedSaved.salary && fixed.insurance === fixedSaved.insurance} onClick={saveFixed}>
            고정 인건비 저장
          </button>
        </section>

        <section className="space-y-2">
          <p className="text-sm font-semibold">매출 채널</p>
          <p className="text-xs text-stone-500">카드사는 오늘 탭에서 “+ 카드사 추가”로 고르면 자동으로 여기에 생겨요. 배달앱·현금 채널만 여기서 켜고 끄세요.</p>
          <ul className="divide-y divide-stone-100 text-sm">
            {channels.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-1.5">
                <span className={c.active ? "" : "text-stone-400"}>
                  {c.name} <span className="text-[11px] text-stone-400">{{ card: "카드", cash: "현금", transfer: "계좌이체", delivery: "배달앱" }[c.kind]}</span>
                </span>
                <button className="btn-ghost px-2 py-1 text-xs" onClick={() => saveChannels(channels.map((x) => (x.id === c.id ? { ...x, active: !x.active } : x)))}>
                  {c.active ? "끄기" : "켜기"}
                </button>
              </li>
            ))}
          </ul>
          <div className="grid grid-cols-[1fr_6rem_4rem] gap-2">
            <input aria-label="새 채널 이름" className="field" placeholder="예: BC카드" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <select aria-label="새 채널 종류" className="field" value={newKind} onChange={(e) => setNewKind(e.target.value as ChannelKind)}>
              <option value="card">카드</option>
              <option value="delivery">배달앱</option>
              <option value="cash">현금</option>
              <option value="transfer">계좌이체</option>
            </select>
            <button
              className="btn-primary px-2"
              disabled={!newName.trim()}
              onClick={() => {
                void saveChannels([...channels, { id: `ch_${newId().slice(0, 8)}`, name: newName.trim(), kind: newKind, active: true }]);
                setNewName("");
              }}
            >
              추가
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
