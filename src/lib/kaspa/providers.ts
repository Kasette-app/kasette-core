/**
 * Contracts between the app and Kaspa. The UI and stores only see these
 * interfaces; `lib/kaspa/index.ts` picks the mock or testnet implementation.
 *
 *   WalletProvider     → user's wallet (Kasware, Kastle… later): address, balance, signing
 *   AccessPassProvider → AccessPass covenant: mint / renew / revoke / read (a covenant output, not a KCC-20 token)
 *   KaspaIndexer       → read side: payment history, network tip
 */
import type { AccessPassState, KaspaAddress, PaymentStep, Tier, TxReceipt, WalletInfo } from "./types";

export type ProviderKind = "mock" | "testnet";

export type PaymentRequest = {
  to: KaspaAddress;
  amountKas: number;
  /** Covenant action the payment funds. */
  action: TxReceipt["action"];
  tier: Tier;
  /** Listening statement of the period being renewed, carried by the same transaction (testnet). */
  statement?: { period: string; tier: Tier; seconds: Record<string, number> };
};

export interface WalletProvider {
  readonly kind: ProviderKind;
  /** Returns the connected wallet, or null without prompting the user. */
  getInfo(): Promise<WalletInfo | null>;
  /** Prompts the user to connect. */
  connect(): Promise<WalletInfo>;
  disconnect(): Promise<void>;
  /**
   * Signs and broadcasts a payment, then waits for confirmations.
   * Reports intermediate steps through `onStep`.
   */
  pay(request: PaymentRequest, onStep: (step: PaymentStep) => void): Promise<TxReceipt>;
  /** Mock only: get free test KAS (on testnet, a link to the public faucet). */
  faucet?(): Promise<WalletInfo>;
  /** Calls back when the wallet changes outside the app (account, network). */
  onChange?(callback: () => void): void;
}

export interface AccessPassProvider {
  readonly kind: ProviderKind;
  /** Reads the pass held by `owner` (covenant state lookup). */
  getState(owner: KaspaAddress): Promise<AccessPassState | null>;
  /** Issues a pass after a confirmed payment. */
  mint(owner: KaspaAddress, tier: Tier, payment: TxReceipt): Promise<AccessPassState>;
  /** Extends a pass by one period, optionally changing tier. */
  renew(owner: KaspaAddress, tier: Tier, payment: TxReceipt): Promise<AccessPassState>;
  /** Deactivates a pass (issuer side). */
  revoke(owner: KaspaAddress): Promise<AccessPassState>;
  /** Returns the deposit of an expired pass to its owner; resolves to the transaction id (testnet covenant only). */
  close?(owner: KaspaAddress): Promise<string>;
}

export interface KaspaIndexer {
  readonly kind: ProviderKind;
  /** Subscription payments made by `owner`, most recent first. */
  getPayments(owner: KaspaAddress): Promise<TxReceipt[]>;
  /** Current virtual DAA score (network tip), for display. */
  getDaaScore(): Promise<number>;
}

/** Shared register of artist requests ("pokes"); absent in the mock, which simulates the count. */
export interface ArtistRequests {
  list(): Promise<import("./testnet/requests").ArtistRequest[]>;
  /** Pokes (`on`) or withdraws a request; resolves to the transaction id. */
  send(name: string, handle: string | undefined, on: boolean): Promise<string>;
}

/** Manual review of ownership proofs, carried by the chain; absent in the mock. */
export interface OwnershipReviews {
  reviewer: string;
  council: import("@/lib/governance/quorum").Council;
  request(r: Omit<import("./testnet/reviews").ReviewRequest, "txId" | "from" | "at">): Promise<string>;
  decide(request: import("./testnet/reviews").ReviewRequest, approved: boolean, reason?: string, alone?: boolean): Promise<string>;
  voteMember: typeof import("./testnet/reviews").voteMember;
  voteSplit: typeof import("./testnet/reviews").voteSplit;
  depositBond: typeof import("./testnet/reviews").depositBond;
  refundBond: typeof import("./testnet/reviews").refundBond;
  reportRights: typeof import("./testnet/reviews").reportRights;
  contestClaim: typeof import("./testnet/reviews").contestClaim;
  voteClaim: typeof import("./testnet/reviews").voteClaim;
  appealCase: typeof import("./testnet/reviews").appealCase;
  applyToCommittee: typeof import("./testnet/reviews").applyToCommittee;
  reportComment: typeof import("./testnet/reviews").reportComment;
  reportProfile: typeof import("./testnet/reviews").reportProfile;
  list(): ReturnType<typeof import("./testnet/reviews").listReviews>;
}

/** Listening statements and payout roots (phase 7), carried by the chain; absent in the mock. */
export interface PayoutLedger {
  treasury: string;
  sendStatement: typeof import("./testnet/statements").sendStatement;
  publishRoot: typeof import("./testnet/statements").publishRoot;
  payOut: typeof import("./testnet/statements").payOut;
  list: typeof import("./testnet/statements").listStatements;
}

/** Release registry: who is paid for a published release (phase 7); absent in the mock. */
export interface ReleaseRegistry {
  register: typeof import("./testnet/releases").registerRelease;
  list: typeof import("./testnet/releases").listReleases;
  /** Title, genre, or visibility of an already registered release. */
  edit: typeof import("./testnet/releases").editRelease;
}

export type KaspaProviders = {
  wallet: WalletProvider;
  accessPass: AccessPassProvider;
  indexer: KaspaIndexer;
  requests?: ArtistRequests;
  reviews?: OwnershipReviews;
  payouts?: PayoutLedger;
  /** Trial refunds (lib/access/trial.ts), carried by the chain; absent in the mock. */
  refunds?: {
    list: typeof import("./testnet/refunds").listRefunds;
    request: typeof import("./testnet/refunds").requestRefund;
    pay: typeof import("./testnet/refunds").payRefund;
  };
  releases?: ReleaseRegistry;
  /** Public timed comments (phase 13), carried by the chain; absent in the mock. */
  comments?: {
    address: string;
    post: typeof import("./testnet/comments").postComment;
    hide: typeof import("./testnet/comments").hideComment;
    list: typeof import("./testnet/comments").listComments;
  };
};
