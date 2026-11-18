/**
 * The mock "chain": what would live in UTXOs and in the indexer, kept in
 * localStorage. Shared by the mock wallet, AccessPass covenant and indexer so
 * they stay consistent with each other.
 */
import type { AccessPassState, KaspaAddress, TxReceipt } from "../types";
import { readJson, writeJson } from "./storage";

const KEY = "kasette.mock.ledger";

type Ledger = {
  balances: Record<KaspaAddress, number>;
  passes: Record<KaspaAddress, AccessPassState>;
  payments: TxReceipt[];
};

const empty = (): Ledger => ({ balances: {}, passes: {}, payments: [] });

export function readLedger(): Ledger {
  return { ...empty(), ...readJson<Partial<Ledger>>(KEY, {}) };
}

export function updateLedger(change: (ledger: Ledger) => void): Ledger {
  const ledger = readLedger();
  change(ledger);
  writeJson(KEY, ledger);
  return ledger;
}
