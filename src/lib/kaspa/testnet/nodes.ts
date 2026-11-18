/**
 * Kasette nodes (roadmap, phase 16): the servers that run the gateway,
 * renterd and ffmpeg for everyone. Their list lives on Kaspa, readable by
 * all: a node is announced with a small transaction to the registry address,
 *
 *   kasette:node:1:{"u":"<gateway url>","s":"<public Sia url>","n":"<name>"}
 *   kasette:node:1:{"off":1}      (withdrawn)
 *
 * the latest announcement of each wallet counting. Anyone may offer a node
 * with a bond; the comité votes it in (`kasette:nodevote:1:<A|R>:<operator>`),
 * see lib/governance/nodeAdmission.ts. Comité members' nodes need no vote.
 */
import { type BondLine, type NodeAnnounce, type NodeCandidate, type NodeRefund, type NodeVote, nodeBonds, nodeCandidates } from "@/lib/governance/nodeAdmission";
import { KaspaError } from "../types";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { REVIEWER_ADDRESS } from "./reviews";

const PREFIX = "kasette:node:1:";
/** Smallest amount Kastle sends (0.2 KAS of test). */
const SOMPI = 20_000_000;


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
/** Gateway and Sia addresses a node may give: https, or http on this machine (test). */
const NODE_URL = /^(https:\/\/[^\s/]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)(\/[^\s]*)?$/i;
const clean = (u: unknown) => (typeof u === "string" && NODE_URL.test(u.trim()) ? u.trim().replace(/\/+$/, "") : undefined);

export type { BondLine, NodeCandidate } from "@/lib/governance/nodeAdmission";

/** Bond asked from a node that is not run by a comité member (KAS of test). */
export const NODE_BOND_SOMPI = Math.round(Number(process.env.NEXT_PUBLIC_KASETTE_NODE_BOND_KAS ?? "200") * 100_000_000) || 0;
const VOTE = "kasette:nodevote:1:";

const UNBOND = "kasette:nodeunbond:1:";

/** Every node offered on chain, with its bond, the comité's votes and whether it is in. */
export async function listNodes(council: { validators: string[]; quorum: number }): Promise<NodeCandidate[]> {
  const { announces, votes } = await readRegistry();
  return nodeCandidates(announces, votes, council, NODE_BOND_SOMPI);
}

/** Every node bond and where it stands. */
export async function listNodeBonds(council: { validators: string[]; quorum: number }): Promise<BondLine[]> {
  const { announces, votes, refunds } = await readRegistry();
  return nodeBonds(announces, votes, refunds, council);
}

async function readRegistry() {
  const txs = (await fullTransactions<ApiTx>(REVIEWER_ADDRESS)).filter((tx) => tx.is_accepted);
  const announces: NodeAnnounce[] = [];
  const votes: NodeVote[] = [];
  const refunds: NodeRefund[] = [];
  for (const tx of txs) {
    const t = text(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    if (!t || !from) continue;
    const at = tx.accepting_block_time ?? tx.block_time ?? 0;
    if (t.startsWith(PREFIX)) {
      try {
        const j = JSON.parse(t.slice(PREFIX.length)) as { u?: string; s?: string; n?: string; off?: number };
        // A bond is money the registry keeps from the operator. When the
        // announcer IS the registry wallet (the comité announcing its own
        // node), it pays itself: the "output" seen here is mostly its change,
        // not a bond. Counting it showed a 20 000 KAS caution for a free,
        // member's announcement.
        const sompi =
          from === REVIEWER_ADDRESS
            ? 0
            : (tx.outputs ?? []).filter((o) => o.script_public_key_address === REVIEWER_ADDRESS).reduce((sum, o) => sum + o.amount, 0);
        const url = clean(j.u);
        announces.push({ operator: from, txId: tx.transaction_id, at, sompi, off: Boolean(j.off) || !url, url, sia: clean(j.s), name: (j.n ?? "").slice(0, 60) });
      } catch {}
    } else if (t.startsWith(VOTE)) {
      const [side, operator] = t.slice(VOTE.length).split(":");
      if ((side === "A" || side === "R" || side === "X") && operator) votes.push({ voter: from, operator, approve: side === "A", slash: side === "X", txId: tx.transaction_id, at });
    } else if (t.startsWith(UNBOND) && from === REVIEWER_ADDRESS) {
      const operator = t.slice(UNBOND.length);
      const sompi = (tx.outputs ?? []).filter((o) => o.script_public_key_address === operator).reduce((sum, o) => sum + o.amount, 0);
      refunds.push({ operator, sompi, txId: tx.transaction_id, at });
    }
  }
  return { announces, votes, refunds };
}

/** Registry wallet: gives a withdrawn node its bond back. */
export async function refundNodeBond(operator: string, sompi: number): Promise<string> {
  try {
    const txId = await requireKastle().sendKaspa(operator, sompi, { payload: toHex(UNBOND + operator) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/**
 * Offers (or updates) a node; Kastle asks to approve. `bondKas`: KAS sent
 * with it as a bond (none for a comité member or an update).
 */
export async function announceNode(node: { url: string; sia?: string; name: string }, bondKas = 0): Promise<string> {
  const url = clean(node.url);
  if (!url) throw new KaspaError("NETWORK", "Adresse du nœud invalide : https://… (ou http://127.0.0.1 pour un test).");
  const sompi = Math.max(SOMPI, Math.round(bondKas * 100_000_000));
  return send({ u: url, ...(clean(node.sia) && { s: clean(node.sia) }), n: node.name.trim().slice(0, 60) }, sompi);
}

/** The operator withdraws their node. */
export const withdrawNode = () => send({ off: 1 });

/** A comité member votes a node in (A), out (R), or out for cheating with its bond kept (X). */
export async function voteNode(operator: string, vote: "A" | "R" | "X"): Promise<string> {
  try {
    const txId = await requireKastle().sendKaspa(REVIEWER_ADDRESS, SOMPI, { payload: toHex(`${VOTE}${vote}:${operator}`) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

async function send(body: object, sompi = SOMPI): Promise<string> {
  try {
    const txId = await requireKastle().sendKaspa(REVIEWER_ADDRESS, sompi, { payload: toHex(PREFIX + JSON.stringify(body)) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}
