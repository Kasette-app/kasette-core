/**
 * Offline listening (Hi-Fi and above): a track is kept in this browser
 * (IndexedDB) as its file — still encrypted for music — with its key, and
 * plays without the network. Kept only while the subscription runs: each
 * saved track carries the pass's end, and is ignored (then dropped) after it.
 */
const DB = "kasette-offline";
const STORE = "tracks";

export type OfflineTrack = { id: string; file: ArrayBuffer; key?: string; title: string; artist: string; until: number; savedAt: number };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** The id a track and quality are kept under. */
export const offlineId = (trackId: string, copy?: string) => `${trackId}|${copy ?? "master"}`;

export async function getOffline(id: string): Promise<OfflineTrack | null> {
  try {
    const t = (await run("readonly", (s) => s.get(id))) as OfflineTrack | undefined;
    if (!t) return null;
    if (t.until < Date.now()) {
      void removeOffline(id);
      return null;
    }
    return t;
  } catch {
    return null;
  }
}

export const saveOffline = (t: OfflineTrack) => run("readwrite", (s) => s.put(t)).then(() => undefined);
export const removeOffline = (id: string) => run("readwrite", (s) => s.delete(id)).then(() => undefined);
export const listOffline = () => run("readonly", (s) => s.getAll()).then((l) => l as OfflineTrack[], () => [] as OfflineTrack[]);
export const clearOffline = () => run("readwrite", (s) => s.clear()).then(() => undefined);
