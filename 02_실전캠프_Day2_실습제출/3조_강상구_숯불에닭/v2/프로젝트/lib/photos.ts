// 영수증·명세표 사진 보관 — 이 브라우저 안에만 (IndexedDB).
//  - 장부 숫자는 localStorage(내 PC 모드)에 있지만 사진은 커서 같이 두면 장부가 터진다. 그래서 사진만 따로 IndexedDB에 넣는다.
//  - 백업 JSON에는 사진이 들어가지 않고, 다른 기기·시연 모드에서는 보이지 않는다.
//    여러 기기에서 같은 사진을 보는 건 캠프 뒤 개인용 버전(로그인 + Supabase Storage)에서 붙인다.
import { notifyPhotosChanged } from "./storage/events";

const DB_NAME = "sootdak-ledger-photos";
const STORE = "photos";
const VERSION = 1;
const MAX_SIDE = 1600; // 긴 쪽 기준. 글자 읽기엔 충분하고 한 장 200~400KB 정도
const QUALITY = 0.72;

export interface PhotoMeta {
  id: string;
  ownerId: string; // 매입 영수증 id
  name: string;
  type: string;
  size: number;
  addedAt: string;
}

interface PhotoRecord extends PhotoMeta {
  blob: Blob;
}

export function photosAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: "id" });
        os.createIndex("ownerId", "ownerId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => db.close();
      }),
  );
}

/** 폰 사진은 3~5MB라 그대로 두면 금방 찬다. 긴 쪽 1600px JPEG으로 줄인다 */
async function shrink(file: File): Promise<Blob> {
  if (typeof createImageBitmap !== "function" || !file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 900_000) {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    if (!blob || blob.size >= file.size) return file;
    return blob;
  } catch {
    return file;
  }
}

/**
 * 사진이 비어 있으면 저장하지 않고 이 오류를 던진다.
 * 2026-12-19: 10/20~11/3 영수증 사진 11장이 0바이트로 저장돼 있었다. OneDrive「카카오톡 받은 파일」처럼
 * 내용이 클라우드에만 있는 파일을 고르면 이름만 있고 내용이 빈 파일이 들어온다. 그런데 장부가 아무 말 없이
 * "사진 붙음"으로 저장했고, 사장님은 사진을 믿고 종이 영수증을 버렸다. 두 달 뒤에야 알았다 — 되살릴 길이 없었다.
 * 그래서 ① 넣기 전에 내용을 실제로 읽어 보고 ② 저장한 뒤 다시 꺼내 크기가 같은지 확인한다.
 */
export class EmptyPhotoError extends Error {
  constructor(public fileName: string) {
    super(`「${fileName}」 사진이 비어 있어요 (0바이트). 저장하지 않았어요. 종이 영수증을 버리기 전에 사진을 다시 올려 주세요.`);
    this.name = "EmptyPhotoError";
  }
}

export async function addPhoto(ownerId: string, file: File): Promise<PhotoMeta> {
  const name = file.name || "사진";
  // 내용을 실제로 읽는다. 클라우드에만 있는 파일은 여기서 빈 값이 나오거나 읽기 오류가 난다
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new EmptyPhotoError(name);
  }
  if (bytes.byteLength === 0) throw new EmptyPhotoError(name);
  // 읽은 내용으로 새로 만든 파일을 쓴다 — 원래 파일 참조가 나중에 비어도 장부 안 사진은 그대로 남는다
  const copy = new File([bytes], name, { type: file.type, lastModified: file.lastModified });
  const blob = await shrink(copy);
  if (blob.size === 0) throw new EmptyPhotoError(name);
  const meta: PhotoMeta = {
    id: `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ownerId,
    name,
    type: blob.type || file.type || "image/jpeg",
    size: blob.size,
    addedAt: new Date().toISOString(),
  };
  const record: PhotoRecord = { ...meta, blob };
  await run("readwrite", (s) => s.add(record) as IDBRequest<IDBValidKey>);
  // 저장한 걸 다시 꺼내 본다. 크기가 다르면 지우고 실패로 알린다
  const saved = await getPhotoBlob(meta.id);
  if (!saved || saved.size !== blob.size) {
    await run("readwrite", (s) => s.delete(meta.id) as IDBRequest<undefined>);
    throw new EmptyPhotoError(name);
  }
  notifyPhotosChanged();
  return meta;
}

export async function listPhotos(ownerId: string): Promise<PhotoMeta[]> {
  if (!photosAvailable()) return [];
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.index("ownerId").getAll(ownerId) as IDBRequest<PhotoRecord[]>);
  return rows
    .map(({ blob, ...meta }) => meta) // eslint-disable-line @typescript-eslint/no-unused-vars
    .sort((a, b) => (a.addedAt < b.addedAt ? -1 : 1));
}

export async function getPhotoBlob(id: string): Promise<Blob | null> {
  if (!photosAvailable()) return null;
  const row = await run<PhotoRecord | undefined>("readonly", (s) => s.get(id) as IDBRequest<PhotoRecord | undefined>);
  return row?.blob ?? null;
}

/**
 * 한번 붙은 사진은 지우지 않는다 (2026-12-19 사장님: "한번 첨부된 영수증은 앞으로 절대 건들지 않도록 막아놔").
 * 사장님은 사진을 올리면 종이 영수증을 버린다. 장부 안 사진이 유일한 원본이라 어떤 화면·버튼에서도 지울 수 없게 한다.
 * 지울 수 있는 건 내용이 빈(0바이트) 사진뿐이다 — 그건 원본이 아니라 잘못 들어온 껍데기다.
 */
export class PhotoLockedError extends Error {
  constructor(public fileName: string) {
    super(`「${fileName}」은 영수증 원본이라 지울 수 없어요. 한번 붙인 사진은 장부에 그대로 남아요.`);
    this.name = "PhotoLockedError";
  }
}

export async function deletePhoto(id: string): Promise<void> {
  if (!photosAvailable()) return;
  const row = await run<PhotoRecord | undefined>("readonly", (s) => s.get(id) as IDBRequest<PhotoRecord | undefined>);
  if (!row) return;
  if (!isEmptyPhoto(row)) throw new PhotoLockedError(row.name);
  await run("readwrite", (s) => s.delete(id) as IDBRequest<undefined>);
  notifyPhotosChanged();
}

/**
 * 영수증·고지서·고정비를 지울 때 부른다. 빈 사진만 지우고, 내용이 있는 사진은 그대로 남긴다.
 * 남긴 사진 수를 돌려준다 (0보다 크면 지우는 쪽이 사장님께 알려야 한다).
 */
export async function deletePhotosOf(ownerId: string): Promise<number> {
  if (!photosAvailable()) return 0;
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.index("ownerId").getAll(ownerId) as IDBRequest<PhotoRecord[]>);
  let kept = 0;
  for (const r of rows) {
    if (isEmptyPhoto(r)) await run("readwrite", (s) => s.delete(r.id) as IDBRequest<undefined>);
    else kept++;
  }
  notifyPhotosChanged();
  return kept;
}

/** 이 주인(영수증 등)에 내용이 있는 사진이 붙어 있나 — 있으면 그 영수증은 지우지 않는다 */
export async function hasLockedPhotos(ownerId: string): Promise<boolean> {
  if (!photosAvailable()) return false;
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.index("ownerId").getAll(ownerId) as IDBRequest<PhotoRecord[]>);
  return rows.some((r) => !isEmptyPhoto(r));
}

/** 사진 칸은 있는데 내용이 빈(0바이트) 사진인가. 이런 사진은 "사진 있음"으로 세지 않는다 */
export function isEmptyPhoto(r: { size?: number; blob?: Blob | null }): boolean {
  return !r.blob || r.blob.size === 0 || r.size === 0;
}

/** 영수증 목록에 사진 개수를 보여 주려고 한 번에 센다. 빈 사진은 빼고 센다 — 그래야 「사진 없는 영수증」에 뜬다 */
export async function countPhotosByOwner(): Promise<Record<string, number>> {
  if (!photosAvailable()) return {};
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.getAll() as IDBRequest<PhotoRecord[]>);
  const out: Record<string, number> = {};
  for (const r of rows) if (!isEmptyPhoto(r)) out[r.ownerId] = (out[r.ownerId] ?? 0) + 1;
  return out;
}

/** 사진이 이 브라우저에서 차지하는 용량 (안내용) */
export async function photosTotalSize(): Promise<{ count: number; bytes: number }> {
  if (!photosAvailable()) return { count: 0, bytes: 0 };
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.getAll() as IDBRequest<PhotoRecord[]>);
  return { count: rows.length, bytes: rows.reduce((a, r) => a + (r.size ?? 0), 0) };
}

// ── 백업·복원용 ──────────────────────────────────────────────────
export type { PhotoRecord };

/** 모든 사진의 정보(블롭 제외). 백업 ZIP 을 만들 때 쓴다 */
export async function listAllPhotos(): Promise<PhotoMeta[]> {
  if (!photosAvailable()) return [];
  const rows = await run<PhotoRecord[]>("readonly", (s) => s.getAll() as IDBRequest<PhotoRecord[]>);
  return rows.map(({ blob, ...meta }) => meta); // eslint-disable-line @typescript-eslint/no-unused-vars
}

/**
 * 여러 장을 한 트랜잭션으로 더한다. 전부 저장되거나 하나도 저장되지 않는다.
 *  - put 이 아니라 add 를 쓴다: 같은 id 가 이미 있으면 그 요청이 실패하고 트랜잭션 전체가 취소된다 (덮어쓰기 금지).
 *  - 저장 공간 부족 등으로 중간에 실패해도 IndexedDB 가 트랜잭션을 되돌린다.
 */
export async function addPhotosAtomic(records: PhotoRecord[]): Promise<void> {
  if (records.length === 0) return;
  if (!photosAvailable()) throw new Error("이 브라우저에서는 사진 저장소를 쓸 수 없어요.");
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let firstError: unknown = null;
    for (const r of records) {
      const req = store.add(r);
      req.onerror = () => {
        if (!firstError) firstError = req.error; // 기본 동작(트랜잭션 취소)을 막지 않는다
      };
    }
    tx.oncomplete = () => {
      db.close();
      notifyPhotosChanged();
      resolve();
    };
    const fail = () => {
      db.close();
      const e = firstError ?? tx.error;
      reject(e instanceof Error ? e : new Error(e ? String(e) : "사진 저장이 취소됐어요"));
    };
    tx.onerror = fail;
    tx.onabort = fail;
  });
}
