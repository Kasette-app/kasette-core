/**
 * Kaspa-facing types. They mirror what the AccessPass covenant (Toccata,
 * SilverScript) exposes, so that swapping the mock providers for testnet ones
 * does not ripple through the UI.
 */

/** Subscription tier, also the "class" of an AccessPass token. */
export type Tier = "STANDARD" | "LOSSLESS" | "HIRES";

/** Kaspa address. Testnet addresses start with `kaspatest:`, mainnet with `kaspa:`. */
export type KaspaAddress = string;

/** Network the app talks to. */
export type KaspaNetwork = "testnet-10" | "mainnet";

/**
 * State carried by the AccessPass UTXO (covenant output, not a KCC-20 token).
 * Non-transferable: the covenant only allows spending it back to `owner`
 * (renew) or to the issuer (revoke).
 *
 * Amounts are in KAS here for readability; the on-chain encoding will use
 * sompi (1 KAS = 100 000 000 sompi), see `kasToSompi`.
 */
export type AccessPassState = {
  owner: KaspaAddress;
  tier: Tier;
  /** Unix ms. */
  issuedAt: number;
  /** Unix ms. */
  expiresAt: number;
  pricePaidKas: number;
  active: boolean;
  /** KAS locked in the pass output (testnet covenant), returned by `close`. */
  depositKas?: number;
  /** The pass has expired and its deposit can be returned now. */
  closable?: boolean;
};

/** Covenant entry points. `READ` is a state lookup, not a transaction. */
export type AccessPassAction = "MINT" | "RENEW" | "REVOKE";

/** Status derived from an AccessPass and the current time, for display. */
export type PassStatus = "NONE" | "ACTIVE" | "EXPIRING" | "EXPIRED" | "REVOKED";

export type TxStatus = "pending" | "confirmed" | "failed";

/** A payment as seen by the indexer (subscription history). */
export type TxReceipt = {
  txId: string;
  action: Exclude<AccessPassAction, "REVOKE">;
  tier: Tier;
  amountKas: number;
  from: KaspaAddress;
  to: KaspaAddress;
  /** Unix ms. */
  createdAt: number;
  /** DAA score of the accepting block. */
  daaScore: number;
  confirmations: number;
  status: TxStatus;
  /** Paid through the AccessPass covenant (testnet, phase 3). */
  covenant?: boolean;
};

export type WalletInfo = {
  address: KaspaAddress;
  balanceKas: number;
  network: KaspaNetwork;
  /** Display name of the wallet software ("Wallet simulé", "Kasware"…). */
  label: string;
};

/** Steps of a payment, reported to the UI while it happens. */
export type PaymentStep =
  | { step: "signing" }
  | { step: "broadcasting"; txId: string }
  | { step: "confirming"; txId: string; confirmations: number; required: number }
  | { step: "minting"; txId: string }
  | { step: "done"; receipt: TxReceipt; pass: AccessPassState };

export type KaspaErrorCode =
  | "NO_WALLET"
  | "USER_REJECTED"
  | "INSUFFICIENT_FUNDS"
  | "NETWORK"
  | "NO_PASS"
  | "NOT_IMPLEMENTED";

export class KaspaError extends Error {
  constructor(
    public readonly code: KaspaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "KaspaError";
  }
}

export const SOMPI_PER_KAS = 100_000_000n;

export function kasToSompi(kas: number): bigint {
  return BigInt(Math.round(kas * 1e8));
}

export function sompiToKas(sompi: bigint): number {
  return Number(sompi) / 1e8;
}
