/**
 * Single entry point to Kaspa. Components and stores import `kaspa` from here
 * and never a concrete provider, so moving to testnet is a configuration
 * change (NEXT_PUBLIC_KASPA_MODE=testnet) once the testnet providers exist.
 */
import { mockAccessPass } from "./mock/mockAccessPass";
import { mockIndexer } from "./mock/mockIndexer";
import { mockWallet } from "./mock/mockWallet";
import type { KaspaProviders } from "./providers";
import { testnetProviders } from "./testnet";

const mockProviders: KaspaProviders = {
  wallet: mockWallet,
  accessPass: mockAccessPass,
  indexer: mockIndexer,
};

/**
 * "testnet" is the historical name of the on-chain mode: it now means "this
 * build talks to a real network", which may be mainnet
 * (NEXT_PUBLIC_KASPA_NETWORK). "mock" keeps everything in the browser.
 * The value is left as "testnet" so the many existing guards keep working.
 */
const RAW_MODE = process.env.NEXT_PUBLIC_KASPA_MODE;
export const KASPA_MODE: "testnet" | "mock" = RAW_MODE === "testnet" || RAW_MODE === "onchain" ? "testnet" : "mock";

export const kaspa: KaspaProviders = KASPA_MODE === "testnet" ? testnetProviders : mockProviders;

export * from "./types";
export type * from "./providers";
