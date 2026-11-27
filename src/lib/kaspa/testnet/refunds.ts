/**
 * Trial refunds on testnet-10 (lib/access/trial.ts):
 *
 *   request - the listener sends 0.2 KAS of test to the treasury with
 *             `kasette:refund:1:<payment txId>`, within the trial;
 *   refund  - the treasury sends the price back to the paying wallet with
 *             `kasette:refunded:1:<payment txId>`.
 *
 * Both are public: anyone can check that a refunded period paid no artist.
 */
import { KaspaError } from "../types";
import { api, clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { TREASURY_ADDRESS } from "./statements";
import { isAddress } from "../address";
import { tr } from "@/lib/i18n";

const REQUEST = "kasette:refund:1:";
const DONE = "kasette:refunded:1:";
/** Smallest amount Kastle sends (0.2 KAS of test); the request itself costs it. */
export const REFUND_REQUEST_SOMPI = 20_000_000;
/** What the treasury sends back: the price, plus the request's own network fee. */
export const refundTotalKas = (amountKas: number) => amountKas + REFUND_REQUEST_SOMPI / 1e8;

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
};

export type RefundRequest = { txId: string; payTxId: string; from: string; at: number; refundTxId?: string; amountKas?: number };

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}
const isTxId = (s: string) => /^[0-9a-f]{64}$/.test(s);

/** Refund requests received by the treasury (the first per payment counts), with the refund once sent. */
export async function listRefunds(): Promise<RefundRequest[]> {
  const txs = (await fullTransactions<ApiTx>(TREASURY_ADDRESS)).filter((tx) => tx.is_accepted);
  const ordered = txs.sort((a, b) => (a.accepting_block_time ?? a.block_time ?? 0) - (b.accepting_block_time ?? b.block_time ?? 0));
  const requests = new Map<string, RefundRequest>();
  const refunded = new Map<string, string>();
  for (const tx of ordered) {
    const t = text(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    if (!t || !from) continue;
    if (t.startsWith(REQUEST)) {
      const payTxId = t.slice(REQUEST.length);
      if (isTxId(payTxId) && !requests.has(payTxId)) {
        requests.set(payTxId, { txId: tx.transaction_id, payTxId, from, at: tx.accepting_block_time ?? tx.block_time ?? 0 });
      }
    } else if (t.startsWith(DONE) && from === TREASURY_ADDRESS) {
      const payTxId = t.slice(DONE.length);
      if (isTxId(payTxId)) refunded.set(payTxId, tx.transaction_id);
    }
  }
  const out = [...requests.values()].map((r) => ({ ...r, refundTxId: refunded.get(r.payTxId) }));
  // What each payment put in the treasury, read from the chain: a refund no
  // longer depends on the payment appearing in a ledger first.
  await Promise.all(
    out.map(async (r) => {
      const amount = await paidToTreasury(r.payTxId).catch(() => undefined);
      if (amount !== undefined) r.amountKas = amount;
    }),
  );
  return out;
}

/**
 * What a refund of `payTxId` would be: the payer and what it put in the
 * treasury, both read from the chain. Used for a payment the app never saw as
 * a subscription (a transfer sent outside the studio, say).
 */
export async function refundTarget(payTxId: string): Promise<{ payer: string; amountKas: number } | undefined> {
  if (!isTxId(payTxId)) return undefined;
  const tx = await api<{
    inputs?: { previous_outpoint_address?: string }[] | null;
    outputs?: { amount?: number | string; script_public_key_address?: string }[] | null;
  }>(`/transactions/${payTxId}?inputs=true&outputs=true`).catch(() => null);
  if (!tx) return undefined;
  const paid = tx.outputs?.find((o) => o.script_public_key_address === TREASURY_ADDRESS);
  // The payer is the first input that is not the treasury itself.
  const payer = tx.inputs?.find((i) => i.previous_outpoint_address && i.previous_outpoint_address !== TREASURY_ADDRESS)?.previous_outpoint_address;
  if (paid?.amount === undefined || !payer) return undefined;
  return { payer, amountKas: Number(paid.amount) / 1e8 };
}

/** What the treasury holds right now, in KAS: a refund can only be paid from it. */
export async function treasuryBalanceKas(): Promise<number> {
  const { balance } = await api<{ balance: number }>(`/addresses/${encodeURIComponent(TREASURY_ADDRESS)}/balance`);
  return Number(balance) / 1e8;
}

/**
 * What a payment really put in the treasury: the amount of its outputs that
 * go there. Reading it from the chain means a refund no longer needs the
 * payment to appear in a ledger first — the treasury can pay any request.
 */
export async function paidToTreasury(payTxId: string): Promise<number | undefined> {
  const tx = await api<{ outputs?: { amount?: number | string; script_public_key_address?: string }[] }>(
    `/transactions/${payTxId}?outputs=true`,
  ).catch(() => null);
  const out = tx?.outputs?.find((o) => o.script_public_key_address === TREASURY_ADDRESS);
  return out?.amount === undefined ? undefined : Number(out.amount) / 1e8;
}

/** Listener side: asks for the refund of their trial payment; Kastle asks to approve. */
export async function requestRefund(payTxId: string): Promise<string> {
  return send(TREASURY_ADDRESS, REFUND_REQUEST_SOMPI, `${REQUEST}${payTxId}`);
}

/**
 * Treasury side: sends the price back, plus the 0.2 KAS the request cost, so a
 * refunded trial costs the listener nothing — not even the network fee.
 */
export async function payRefund(payTxId: string, to: string, sompi: number): Promise<string> {
  return send(to, Math.round(sompi) + REFUND_REQUEST_SOMPI, `${DONE}${payTxId}`);
}

async function send(to: string, sompi: number, payload: string): Promise<string> {
  if (!isAddress(to)) throw new KaspaError("NOT_IMPLEMENTED", tr("err.treasuryAddressNotConfigured"));
  try {
    const txId = await requireKastle().sendKaspa(to, Math.floor(sompi), { payload: toHex(payload) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}
