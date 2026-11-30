import type { ChannelSale, DailySale, DailyWeather, Month, MonthClosing, Rule, Setting, Shift, Staff, Transaction, UploadRecord } from "../types";
import type { BatchOp } from "./batch";
import { LocalStore } from "./local";
import { SupabaseStore } from "./supabase";
export type { BatchOp } from "./batch";

// 저장 방식이 둘이라 화면은 이 인터페이스만 본다.
//  - 내 PC 모드(local): 이 컴퓨터 브라우저에만 저장. 실제 숫자는 여기서만.
//  - 시연 모드(supabase): 인터넷 데이터 창고. 로그인이 없으니 가짜 데이터만.
export interface Store {
  mode: "local" | "supabase" | "viewer";
  // batch 가 "전부 되거나 전부 안 되는가". 내 PC 모드는 true(한 번의 setItem). 시연 모드(Supabase)는 false — 표마다 따로 쓰므로 중간에 실패하면 반쪽이 남는다.
  readonly batchAtomic: boolean;
  // 여러 항목을 한 번에 저장. 오늘 마감·올리기·영수증이 쓴다 (lib/storage/batch.ts)
  batch(ops: BatchOp[]): Promise<void>;
  listTransactions(month: Month): Promise<Transaction[]>;
  saveTransactions(txs: Transaction[]): Promise<void>;
  deleteTransaction(id: string): Promise<void>;
  listRules(): Promise<Rule[]>;
  saveRule(rule: Rule): Promise<void>;
  deleteRule(id: string): Promise<void>;
  listChannelSales(month: Month): Promise<ChannelSale[]>;
  saveChannelSales(sales: ChannelSale[]): Promise<void>;
  getClosing(month: Month): Promise<MonthClosing | null>;
  saveClosing(c: MonthClosing): Promise<void>;
  listUploads(): Promise<UploadRecord[]>;
  saveUpload(u: UploadRecord): Promise<void>;
  deleteMonth(month: Month): Promise<void>;
  // v2 — 오늘 마감 입력
  listDailySales(month: Month): Promise<DailySale[]>;
  saveDailySales(date: string, sales: DailySale[]): Promise<void>; // 그날 것을 통째로 바꿈
  listShifts(month: Month): Promise<Shift[]>;
  saveShifts(date: string, shifts: Shift[]): Promise<void>; // 그날 것을 통째로 바꿈
  listStaff(): Promise<Staff[]>;
  saveStaff(staff: Staff): Promise<void>;
  listAllDailySales(): Promise<DailySale[]>; // 날씨 분석용 (전체 기간)
  listAllShifts(): Promise<Shift[]>;
  listWeather(from: string, to: string): Promise<DailyWeather[]>;
  saveWeather(records: DailyWeather[]): Promise<void>;
  getSetting<T>(key: string): Promise<T | null>;
  saveSetting<T>(key: string, value: T): Promise<void>;
}

// 열쇠가 있어도 NEXT_PUBLIC_STORAGE=supabase 가 아니면 절대 Supabase로 보내지 않는다.
//  - viewer(폰 보기): 개인용 사이트. 로그인한 허락 계정만, PC가 올린 장부 사본을 보기만 한다 (lib/snapshot.ts)
export type StorageMode = "local" | "supabase" | "viewer";
export function storageMode(): StorageMode {
  const want = process.env.NEXT_PUBLIC_STORAGE;
  const hasKeys = hasSupabaseKeys();
  if (want === "supabase" && hasKeys) return "supabase";
  if (want === "viewer" && hasKeys) return "viewer";
  return "local";
}
export const hasSupabaseKeys = () => !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let store: Store | null = null;
export function getStore(): Store {
  if (!store) {
    const m = storageMode();
    store = m === "supabase" ? new SupabaseStore() : new LocalStore(m === "viewer" ? "viewer" : "local");
  }
  return store;
}
