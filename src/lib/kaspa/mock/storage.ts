/**
 * localStorage helpers for the mock layer. Every access is guarded: storage can
 * be missing (SSR, private mode) or throw (quota, blocked site data).
 */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the mock keeps working for this page load only.
  }
}

export function removeKey(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

export function randomFrom(charset: string, length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => charset[b % charset.length]).join("");
}

export const randomTestnetAddress = () => `kaspatest:qq${randomFrom(BECH32, 59)}`;
export const randomTxId = () => randomFrom("0123456789abcdef", 64);
