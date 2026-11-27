/**
 * Timed comments on chain (roadmap, phase 13), on the KaPost model: each
 * comment is a transaction the author sends to their own address, signed in
 * Kastle, so it costs only the network fee (the amount comes back):
 *
 *   kasette:comment:1:{json}   t track, x text, s second, r reply-to tx, n pseudonym
 *   kasette:hide:1:<tx id>     the track's artist hides a comment
 *
 * Readers find them without an indexer: only subscribers' comments count,
 * so the site reads the history of the wallets that paid a subscription (and
 * of the artists, for hides). Subscribers' comments may also come through the
 * nodes, signed instead of paid (lib/gateway/relay.ts). Comments sent to the former comments address
 * (0.2 KAS each, first version) are still read.
 *
 * Reports go through the validator registry (reviews.ts, kasette:creport:1).
 */
import type { ChainComment, Hide } from "@/lib/community/chainComments";
import { relayPost, relayedBy } from "@/lib/gateway/relay";
import { clearApiCache, fullTransactions } from "./chain";
import { currentKastleAccount, kastleSendError, requireKastle } from "./kastle";
import { REVIEWER_ADDRESS } from "./reviews";
import { SESSION_PREFIX, sendFromSession, sessionWallet } from "./sessionWallet";
import { tr } from "@/lib/i18n";

export const COMMENTS_ADDRESS: string = process.env.NEXT_PUBLIC_KASETTE_COMMENTS_ADDRESS || REVIEWER_ADDRESS;
/**
 * The amount carried by a payload self-send (comments, hides, messages). It goes
 * back to the same wallet, so it is not a cost, but Kaspa refuses tiny outputs:
 * under a few hundredths of KAS the "storage mass" of the transaction exceeds the
 * network maximum ("Storage mass exceeds maximum"). 0.2 KAS is the value KaChat
 * uses for the same reason; only the fee (~0.00002 KAS) is really spent.
 */
const SOMPI = 20_000_000;
const COMMENT = "kasette:comment:1:";
const HIDE = "kasette:hide:1:";

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { script_public_key_address?: string | null }[] | null;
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

/**
 * A subscriber's comment, message or profile goes through the Kasette nodes,
 * signed but not paid ("tout compris", lib/gateway/relay.ts). Otherwise —
 * no subscription, quota reached, nodes down, other kinds — it is a
 * self-send: the amount returns to the author, only the network fee is
 * spent. With a built-in wallet (sessionWallet.ts), it signs without Kastle.
 */
export async function postPayload(payload: string): Promise<string> {
  const me = await currentKastleAccount();
  if (!me) throw new Error(tr("err.connectYourAccountTo"));
  const relayed = await relayPost(me, payload).catch(() => null);
  if (relayed) return relayed;
  if (await sessionWallet(me)) return sendFromSession(payload);
  try {
    const txId = await requireKastle().sendKaspa(me, SOMPI, { payload: toHex(payload) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

export function postComment(c: { trackId: string; text: string; second?: number; replyTo?: string; name: string }): Promise<string> {
  return postPayload(
    COMMENT +
      JSON.stringify({
        t: c.trackId,
        x: c.text.slice(0, 500),
        ...(c.second !== undefined && { s: Math.round(c.second) }),
        ...(c.replyTo && { r: c.replyTo }),
        n: c.name.slice(0, 40),
      }),
  );
}

export function hideComment(commentTxId: string): Promise<string> {
  return postPayload(HIDE + commentTxId);
}

/** A payload written by a wallet itself or by its built-in wallet (attributed to the owner). */
export type Authored = { txId: string; from: string; at: number; text: string };

/**
 * Every payload written by `wallets` (self-sends, directly or through their
 * built-in wallet), plus what was sent to the former comments address.
 * Shared by comments and private messages.
 */
export async function authoredPayloads(wallets: string[] = [], opts: { verify?: boolean } = {}): Promise<Authored[]> {
  const out: Authored[] = [];
  const seen = new Set<string>();
  const read = (sources: { address: string; own: boolean; owner?: string }[]) =>
    Promise.all(sources.map(async (src) => ({ src, txs: await fullTransactions<ApiTx>(src.address).catch(() => [] as ApiTx[]) })));
  const owners = [...new Set(wallets)].filter((w) => w !== COMMENTS_ADDRESS);
  const first = await read([{ address: COMMENTS_ADDRESS, own: false }, ...owners.map((address) => ({ address, own: true }))]);
  // Built-in wallets: a top-up sent by W with `kasette:session:1:W` names W's key.
  const sessions = new Map<string, string>();
  for (const { txs } of first) {
    for (const tx of txs) {
      const sender = tx.inputs?.[0]?.previous_outpoint_address;
      const t = text(tx.payload);
      // Only the owner can name their own key (the top-up comes from them).
      if (!sender || t !== SESSION_PREFIX + sender) continue;
      for (const o of tx.outputs ?? []) if (o.script_public_key_address && o.script_public_key_address !== sender) sessions.set(o.script_public_key_address, sender);
    }
  }
  const second = await read([...sessions].map(([address, owner]) => ({ address, own: true, owner })));
  for (const { src, txs } of [...first, ...second]) for (const tx of txs) {
    if (!tx.is_accepted || seen.has(tx.transaction_id)) continue;
    const t = text(tx.payload);
    const sender = tx.inputs?.[0]?.previous_outpoint_address;
    // In a wallet's own history, only what it wrote itself counts.
    if (!t || !sender || (src.own && sender !== src.address)) continue;
    seen.add(tx.transaction_id);
    // A built-in wallet writes on behalf of its owner.
    out.push({ txId: tx.transaction_id, from: src.owner ?? sender, at: tx.accepting_block_time ?? tx.block_time ?? 0, text: t });
  }
  // Actions relayed by the nodes, signed by their authors (or their built-in wallet).
  // Every wallet, the former comments address included: on mainnet it is the
  // treasury, which can hold a pass too (the operator's own).
  for (const r of await relayedBy([...new Set(wallets)], { verify: opts.verify, sessions }).catch(() => [])) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ txId: r.id, from: r.from, at: r.at, text: r.text });
  }
  return out;
}

/** Comments and hides written by `wallets`. */
export async function listComments(wallets: string[] = []): Promise<{ comments: ChainComment[]; hides: Hide[] }> {
  const comments: ChainComment[] = [];
  const hides: Hide[] = [];
  for (const { txId, from, at, text: t } of await authoredPayloads(wallets)) {
    if (t.startsWith(COMMENT)) {
      try {
        const j = JSON.parse(t.slice(COMMENT.length)) as { t?: string; x?: string; s?: number; r?: string; n?: string };
        if (j.t && j.x) {
          comments.push({
            txId,
            wallet: from,
            at,
            trackId: j.t,
            text: j.x,
            ...(typeof j.s === "number" && { second: j.s }),
            ...(j.r && { replyTo: j.r }),
            name: j.n || tr("err.subscriber"),
          });
        }
      } catch {}
    } else if (t.startsWith(HIDE)) {
      hides.push({ commentTxId: t.slice(HIDE.length), by: from });
    }
  }
  return { comments, hides };
}
