/**
 * Read side of testnet-10 through the public REST API (api-tn10.kaspa.org):
 * transactions, subscription payments of an address, network tip.
 *
 * A subscription payment is a transaction from the subscriber to the Kasette
 * payment address whose payload is `kasette:1:<ACTION>:<TIER>` (before the
 * covenant) or `kasette:2:…` (covenant mint or renewal), UTF-8, hex on the
 * wire. Passes paid before the covenant are derived from their payments with
 * the covenant's rules (`passFromPayments`).
 *
 * Reads that several views make at once (history, tip) go through `cached`;
 * a transaction sent from here clears the cache and is shown as pending until
 * the API indexes it (`rememberPending`).
 */
import { CONFIRMATIONS_REQUIRED, DAY_MS, SUBSCRIPTION_DAYS, TESTNET_API_URL, TIERS } from "@/config/constants";
import { type AccessPassState, KaspaError, type KaspaAddress, type Tier, type TxReceipt, sompiToKas } from "../types";
import { tr } from "@/lib/i18n";

const PAYLOAD_PREFIX = "kasette:1:";
/** Payload of a covenant mint or renewal (./pass.ts): `kasette:2:<ACTION>:<TIER>:<expires>`. */
const COVENANT_PREFIX = "kasette:2:";
const ACTIONS = ["MINT", "RENEW"] as const;

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${TESTNET_API_URL}${path}`, init);
  } catch {
    throw new KaspaError("NETWORK", tr("err.networkApiUnreachable"));
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new KaspaError("NETWORK", tr("err.networkApiError", { a: res.status, b: detail ? ` ${detail}` : "" }));
  }
  return (await res.json()) as T;
}

const cache = new Map<string, { at: number; value: Promise<unknown> }>();

/** GET `path`, shared with any identical read of the last `ttlMs`. */
export function cached<T>(path: string, ttlMs = 5_000): Promise<T> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = api<T>(path);
  cache.set(path, { at: Date.now(), value });
  value.catch(() => cache.delete(path));
  return value;
}

/** Forgets every cached read (after a transaction changed the chain). */
export function clearApiCache() {
  cache.clear();
}

// ---------- transactions sent but not indexed yet ----------

const PENDING_KEY = "kasette.testnet.pending";
/** A broadcast transaction the API has not shown after this long is dropped (rejected or replaced). */
const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

function readPending(): TxReceipt[] {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") as TxReceipt[];
    return Array.isArray(list) ? list.filter((r) => Date.now() - r.createdAt < PENDING_MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function writePending(list: TxReceipt[]) {
  try {
    if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list));
    else localStorage.removeItem(PENDING_KEY);
  } catch {}
}

/** Keeps a just-broadcast payment visible as pending until the API indexes it. */
export function rememberPending(receipt: TxReceipt) {
  writePending([...readPending().filter((r) => r.txId !== receipt.txId), { ...receipt, status: "pending", confirmations: 0 }]);
  clearApiCache();
}

/** Payload of a subscription payment, as hex. */
export function encodePayload(action: TxReceipt["action"], tier: Tier): string {
  return [...new TextEncoder().encode(`${PAYLOAD_PREFIX}${action}:${tier}`)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function decodePayload(hex: string | null | undefined): { action: TxReceipt["action"]; tier: Tier; covenant: boolean } | null {
  if (!hex || hex.length % 2) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16))));
  } catch {
    return null;
  }
  const covenant = text.startsWith(COVENANT_PREFIX);
  if (!covenant && !text.startsWith(PAYLOAD_PREFIX)) return null;
  const [action, tier] = text.slice(PAYLOAD_PREFIX.length).split(":");
  if (!ACTIONS.includes(action as (typeof ACTIONS)[number]) || !(tier! in TIERS)) return null;
  return { action: action as TxReceipt["action"], tier: tier as Tier, covenant };
}

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  block_time?: number | null;
  is_accepted?: boolean | null;
  accepting_block_blue_score?: number | null;
  accepting_block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { script_public_key_address?: string | null; amount: number }[] | null;
};

export async function getTipScore(): Promise<number> {
  return (await cached<{ blueScore: number }>("/info/virtual-chain-blue-score", 1_000)).blueScore;
}

export async function getTx(txId: string): Promise<ApiTx | null> {
  try {
    return await api<ApiTx>(`/transactions/${txId}?inputs=false&outputs=false`);
  } catch (e) {
    // Not indexed yet right after the broadcast.
    if (e instanceof KaspaError && /404/.test(e.message)) return null;
    throw e;
  }
}

/** A transaction seen as a subscription receipt, or null if it is not one. */
function toReceipt(tx: ApiTx, owner: KaspaAddress, payTo: KaspaAddress, tip: number): TxReceipt | null {
  const meta = decodePayload(tx.payload);
  if (!meta) return null;
  if (!tx.inputs?.some((i) => i.previous_outpoint_address === owner)) return null;
  // A covenant payment pays the treasury at output 0 only; later outputs are the pass and the change
  // (which also goes to payTo when the payer is the treasury itself).
  const paying = meta.covenant ? (tx.outputs ?? []).slice(0, 1) : (tx.outputs ?? []);
  const sompi = paying.filter((o) => o.script_public_key_address === payTo).reduce((s, o) => s + o.amount, 0);
  if (!sompi) return null;
  const accepted = Boolean(tx.is_accepted && tx.accepting_block_blue_score);
  const confirmations = accepted ? Math.max(0, tip - tx.accepting_block_blue_score! + 1) : 0;
  return {
    txId: tx.transaction_id,
    action: meta.action,
    tier: meta.tier,
    amountKas: sompiToKas(BigInt(sompi)),
    from: owner,
    to: payTo,
    createdAt: tx.accepting_block_time ?? tx.block_time ?? Date.now(),
    daaScore: tx.accepting_block_blue_score ?? 0,
    confirmations,
    status: confirmations >= CONFIRMATIONS_REQUIRED ? "confirmed" : "pending",
    covenant: meta.covenant,
  };
}

/**
 * Every transaction of `address`, newest first, inputs resolved. The API pages
 * by 500: reading only the first page made old releases, profiles and comments
 * silently disappear once an address had more history. Capped at 20 pages
 * (10 000 transactions) so a very busy address cannot stall a page load.
 */
const PAGE = 500;
const MAX_PAGES = 20;
export async function fullTransactions<T = ApiTx>(
  address: KaspaAddress,
  /** Only these fields (the API sends less, much faster); `ttlMs`: how long a read is reused. */
  opts: { fields?: string[]; ttlMs?: number } = {},
): Promise<T[]> {
  const fields = opts.fields?.length ? `&fields=${opts.fields.join(",")}` : "";
  const base = `/addresses/${encodeURIComponent(address)}/full-transactions?limit=${PAGE}&resolve_previous_outpoints=light${fields}`;
  const all: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await cached<T[]>(`${base}&offset=${page * PAGE}`, opts.ttlMs);
    all.push(...batch);
    if (batch.length < PAGE) break;
  }
  return all;
}

/** Subscription payments sent by `owner` to `payTo`, most recent first (last 500 transactions of the address). */
export async function getPayments(owner: KaspaAddress, payTo: KaspaAddress): Promise<TxReceipt[]> {
  const [txs, tip] = await Promise.all([fullTransactions(owner), getTipScore()]);
  const onChain = txs.map((tx) => toReceipt(tx, owner, payTo, tip)).filter((r): r is TxReceipt => r !== null);
  // Sent from here but not indexed yet: shown as pending; forgotten once indexed.
  const seen = new Set(onChain.map((r) => r.txId));
  const pending = readPending().filter((r) => r.from === owner);
  writePending(readPending().filter((r) => !seen.has(r.txId)));
  return [...onChain, ...pending.filter((r) => !seen.has(r.txId))].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * The pass the covenant would hold after these payments: a confirmed payment
 * of at least the tier price mints or extends it by one period,
 * expiry = max(payment time, current expiry) + 30 days, tier = last paid tier.
 */
export function passFromPayments(owner: KaspaAddress, payments: TxReceipt[]): AccessPassState | null {
  const valid = [...payments]
    .filter((p) => p.status === "confirmed" && p.amountKas >= TIERS[p.tier].priceKas)
    .sort((a, b) => a.createdAt - b.createdAt);
  return valid.reduce<AccessPassState | null>((pass, p) => {
    const start: number = pass ? Math.max(p.createdAt, pass.expiresAt) : p.createdAt;
    return {
      owner,
      tier: p.tier,
      issuedAt: pass?.issuedAt ?? p.createdAt,
      expiresAt: start + SUBSCRIPTION_DAYS * DAY_MS,
      pricePaidKas: p.amountKas,
      active: true,
    };
  }, null);
}
