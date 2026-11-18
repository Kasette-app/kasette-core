/**
 * Mock clock. Lets the demo "travel in time" to show an expiring or expired
 * pass without waiting 30 days. Only the mock layer and the UI use it; real
 * providers will rely on the DAA score / block time.
 */
import { BLOCKS_PER_SECOND } from "@/config/constants";
import { readJson, writeJson } from "./storage";

const KEY = "kasette.mock.clockOffset";
type Listener = () => void;
const listeners = new Set<Listener>();

let offset = 0;
let loaded = false;

/** On testnet, real time only: a shift saved by the demo tools must not move real expiries. */
const TIME_TRAVEL = process.env.NEXT_PUBLIC_KASPA_MODE !== "testnet";

function ensureLoaded() {
  if (!loaded && typeof window !== "undefined") {
    offset = TIME_TRAVEL ? readJson<number>(KEY, 0) : 0;
    loaded = true;
  }
}

export function now(): number {
  ensureLoaded();
  return Date.now() + offset;
}

export function getClockOffset(): number {
  ensureLoaded();
  return offset;
}

export function shiftClock(ms: number) {
  ensureLoaded();
  offset += ms;
  writeJson(KEY, offset);
  listeners.forEach((l) => l());
}

export function resetClock() {
  offset = 0;
  writeJson(KEY, 0);
  listeners.forEach((l) => l());
}

export function onClockChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Fake virtual DAA score, growing at 10 per second from an arbitrary origin
 * (roughly where testnet-10 is in 2026).
 */
const DAA_ORIGIN_MS = Date.UTC(2026, 0, 1);
const DAA_ORIGIN_SCORE = 412_000_000;

export function mockDaaScore(at = now()): number {
  return DAA_ORIGIN_SCORE + Math.floor(((at - DAA_ORIGIN_MS) / 1000) * BLOCKS_PER_SECOND);
}
