/**
 * Listening statements and payout roots (roadmap, phase 7), on testnet-10.
 *
 *   statement - at the end of a period, the subscriber sends 0.2 KAS of test
 *               to the treasury with `kasette:listen:1:{json}`: period start,
 *               tier and seconds per artist. Public by choice: anyone can
 *               recount, and anyone can see what each wallet listened to.
 *   payout    - the treasury pays the registered artists of a period,
 *               `kasette:paid:1:<period>:<root>`, one output per wallet. A
 *               period can be topped up when statements arrive later: only
 *               what a wallet has not received yet for it is paid.
 *   root      - the treasury publishes `kasette:payout:1:<period>:<root>`,
 *               the Merkle root of the amounts owed per artist, so each
 *               artist can check their line.
 *
 * The amounts follow the user-centric model of lib/payouts.ts: each
 * statement shares only its own subscription.
 */
import { SUBSCRIPTION_COVENANT_ADDRESS } from "@/config/constants";
import { KaspaError, type Tier } from "../types";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { isAddress } from "../address";

export const TREASURY_ADDRESS: string = SUBSCRIPTION_COVENANT_ADDRESS;
const SOMPI = 20_000_000;
const STATEMENT = "kasette:listen:1:";
const ROOT = "kasette:payout:1:";
const PAID = "kasette:paid:1:";
/** Smallest output Kastle builds; smaller amounts wait for a later period. */
export const MIN_PAYOUT_SOMPI = 20_000_000;
const TIERS_OK: Tier[] = ["STANDARD", "LOSSLESS", "HIRES"];

export type Statement = {
  txId: string;
  /** Subscriber wallet. */
  from: string;
  at: number;
  /** Period start, YYYY-MM-DD (UTC). */
  period: string;
  tier: Tier;
  /** Seconds listened per artist id. */
  seconds: Record<string, number>;
};

export type PublishedRoot = { period: string; root: string; txId: string; at: number };
/** A subscription payment received by the treasury (mint or renewal), from its payload. */
export type SubscriptionPayment = { from: string; tier: Tier; at: number; txId: string };

/** A payout transaction of a period, with what each wallet received. */
export type PaidPeriod = PublishedRoot & { outputs: Record<string, number> };

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { script_public_key_address?: string | null; amount: number }[] | null;
};

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}

export const periodKey = (start: number) => new Date(start).toISOString().slice(0, 10);

async function send(payload: string): Promise<string> {
  if (!isAddress(TREASURY_ADDRESS)) {
    throw new KaspaError("NOT_IMPLEMENTED", "Adresse du trésor non configurée (NEXT_PUBLIC_KASETTE_PAY_ADDRESS).");
  }
  try {
    const txId = await requireKastle().sendKaspa(TREASURY_ADDRESS, SOMPI, { payload: toHex(payload) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Subscriber side: publishes this period's listening, per artist (whole seconds). */
export function sendStatement(period: string, tier: Tier, seconds: Record<string, number>): Promise<string> {
  const a = Object.fromEntries(Object.entries(seconds).filter(([, s]) => s >= 1).map(([id, s]) => [id, Math.round(s)]));
  return send(STATEMENT + JSON.stringify({ p: period, t: tier, a }));
}

/**
 * Treasury side: pays a period in one transaction (Kastle builds and signs
 * it from the treasury wallet), outputs merged per wallet. Returns the
 * transaction id.
 */
export async function payOut(period: string, root: string, outputs: { address: string; sompi: number }[]): Promise<string> {
  const merged = new Map<string, number>();
  for (const o of outputs) merged.set(o.address, (merged.get(o.address) ?? 0) + o.sompi);
  const list = [...merged].filter(([, s]) => s >= MIN_PAYOUT_SOMPI).map(([address, s]) => ({ address, amount: String(Math.floor(s)) }));
  if (list.length === 0) throw new KaspaError("NETWORK", "Aucun montant au-dessus du minimum de versement (0,2 KAS).");
  try {
    const kastle = requireKastle();
    const built = await kastle.buildTransaction(list, { payload: toHex(`${PAID}${period}:${root}`) });
    if (built.transactions.length !== 1) throw new Error("batch");
    const txId = await kastle.signAndBroadcastTx("testnet-10", built.transactions[0]!.txJson);
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Treasury side: publishes the Merkle root of a period's payouts. */
export function publishRoot(period: string, root: string): Promise<string> {
  return send(`${ROOT}${period}:${root}`);
}

/**
 * Statements received by the treasury (the latest per wallet and period
 * wins) and the payout roots it published.
 */
export async function listStatements(): Promise<{ statements: Statement[]; roots: PublishedRoot[]; paid: PaidPeriod[]; payments: SubscriptionPayment[] }> {
  const txs = (await fullTransactions<ApiTx>(TREASURY_ADDRESS)).filter((tx) => tx.is_accepted);
  const latest = new Map<string, Statement>();
  const roots: PublishedRoot[] = [];
  const paid: PaidPeriod[] = [];
  const payments: SubscriptionPayment[] = [];
  for (const tx of txs) {
    const t = text(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    const at = tx.accepting_block_time ?? tx.block_time ?? 0;
    if (!t || !from) continue;
    // Subscription payments (before the covenant: kasette:1; covenant: kasette:2).
    const pay = t.match(/^kasette:[12]:(MINT|RENEW):(STANDARD|LOSSLESS|HIRES)/);
    if (pay && from !== TREASURY_ADDRESS) payments.push({ from, tier: pay[2] as Tier, at, txId: tx.transaction_id });
    // A statement on its own, or carried by a pass mint or renewal (`kasette:2:…:L{…}`).
    const carried = t.startsWith("kasette:2:") ? t.indexOf(":L{") : -1;
    if (t.startsWith(STATEMENT) || carried >= 0) {
      try {
        const j = JSON.parse(carried >= 0 ? t.slice(carried + 2) : t.slice(STATEMENT.length)) as { p?: string; t?: Tier; a?: Record<string, number> };
        if (!j.p || !/^\d{4}-\d{2}-\d{2}$/.test(j.p) || !j.t || !TIERS_OK.includes(j.t) || !j.a) continue;
        const seconds = Object.fromEntries(Object.entries(j.a).filter(([id, s]) => typeof id === "string" && Number.isFinite(s) && s > 0));
        const key = `${from}|${j.p}`;
        const prev = latest.get(key);
        if (!prev || prev.at <= at) latest.set(key, { txId: tx.transaction_id, from, at, period: j.p, tier: j.t, seconds });
      } catch {}
    } else if ((t.startsWith(ROOT) || t.startsWith(PAID)) && from === TREASURY_ADDRESS) {
      const isPaid = t.startsWith(PAID);
      const [period, root] = t.slice((isPaid ? PAID : ROOT).length).split(":");
      if (!period || !root || !/^[0-9a-f]{64}$/.test(root)) continue;
      if (!isPaid) roots.push({ period, root, txId: tx.transaction_id, at });
      else {
        const outputs: Record<string, number> = {};
        for (const o of tx.outputs ?? []) {
          const a = o.script_public_key_address;
          if (a && a !== TREASURY_ADDRESS) outputs[a] = (outputs[a] ?? 0) + o.amount;
        }
        paid.push({ period, root, txId: tx.transaction_id, at, outputs });
      }
    }
  }
  return {
    statements: [...latest.values()].sort((a, b) => b.at - a.at),
    roots: roots.sort((a, b) => b.at - a.at),
    paid: paid.sort((a, b) => b.at - a.at),
    payments: payments.sort((a, b) => a.at - b.at),
  };
}

const sha256 = async (data: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Line of the payout tree: `artistId:sompi`. */
export const payoutLine = (artistId: string, sompi: number) => `${artistId}:${sompi}`;

/**
 * Merkle root of the payout lines (sorted, SHA-256, an odd node is carried
 * up as is). Anyone with the lines can recompute it.
 */
export async function merkleRoot(lines: string[]): Promise<string> {
  let level = await Promise.all([...lines].sort().map((l) => sha256(l)));
  if (level.length === 0) return hex(await sha256(""));
  while (level.length > 1) {
    const next: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const [a, b] = [level[i]!, level[i + 1]];
      next.push(b ? await sha256(new Uint8Array([...a, ...b])) : a);
    }
    level = next;
  }
  return hex(level[0]!);
}
