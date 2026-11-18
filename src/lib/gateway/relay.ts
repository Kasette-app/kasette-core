/**
 * "Tout compris": a subscriber's comments, messages, message key and profile
 * go through the Kasette nodes instead of each being a transaction they pay
 * (gateway/relay.mjs). The wallet signs `kasette:relay:1:<sha256>:<time>`,
 * the action is sent to every built-in node, and readers merge what the nodes
 * keep with what is on chain. Without a subscription, past the quota or with
 * every node down, the action goes on chain as before (comments.ts).
 *
 * The signature travels with each action: the mailbox checks it, so a node
 * cannot put words in someone's mouth. Public comments and profiles only
 * check that the text matches what was signed — verifying every signature
 * would load the 11 MB Kaspa SDK for anyone reading a comment.
 */
import { signWithSession, signedBy } from "@/lib/kaspa/testnet/sessionWallet";
import { BUILT_IN } from "./nodes";

export const RELAY_PREFIX = "kasette:relay:1:";
/** Must match RELAYABLE in gateway/relay.mjs. */
const RELAYABLE = ["kasette:comment:1:", "kasette:msg:1:", "kasette:hide:1:", "kasette:mkey:1:", "kasette:profile:1:"];
export const relayable = (text: string) => RELAYABLE.some((p) => text.startsWith(p));

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const relayMessageFor = async (text: string, at: number) => `${RELAY_PREFIX}${await sha256Hex(text)}:${at}`;

const nodes = () => BUILT_IN.map((n) => n.url);

export type RelayUsage = { tier: string | null; counted?: number; limit?: number; left?: number };

/** What `account` may still send through the nodes this month (kept 5 minutes). */
const usageCache = new Map<string, { at: number; value: Promise<RelayUsage> }>();
export function relayUsage(account: string, force = false): Promise<RelayUsage> {
  const hit = usageCache.get(account);
  if (!force && hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
  const value = (async () => {
    for (const url of nodes()) {
      const r = await fetch(`${url}/relay/usage?account=${encodeURIComponent(account)}`).catch(() => null);
      if (r?.ok) return (await r.json()) as RelayUsage;
    }
    return { tier: null };
  })();
  usageCache.set(account, { at: Date.now(), value });
  return value;
}

/**
 * Sends `text` through the nodes, signed by `account`'s wallet. Returns the
 * action's id, or null when it must go on chain instead (no subscription,
 * quota reached, nodes unreachable, not a relayed kind).
 */
export async function relayPost(account: string, text: string): Promise<string | null> {
  if (!relayable(text)) return null;
  const usage = await relayUsage(account).catch(() => ({ tier: null }) as RelayUsage);
  if (!usage.tier || usage.left === 0) return null;
  const message = await relayMessageFor(text, Date.now());
  const signed = await signWithSession(message);
  const body = JSON.stringify({ text, message, signature: signed.signature, publicKey: signed.publicKey });
  const answers = await Promise.all(
    nodes().map((url) =>
      fetch(`${url}/relay`, { method: "POST", headers: { "Content-Type": "application/json" }, body })
        .then(async (r) => (r.ok ? ((await r.json()) as { id: string; left?: number }) : null))
        .catch(() => null),
    ),
  );
  const ok = answers.find(Boolean);
  if (!ok) return null;
  usageCache.set(account, { at: Date.now(), value: Promise.resolve({ ...usage, left: ok.left }) });
  readCache.clear();
  return ok.id;
}

export type RelayRecord = { id: string; from: string; at: number; text: string; message: string; signature: string; publicKey: string };

const readCache = new Map<string, { at: number; value: Promise<RelayRecord[]> }>();

/** Every node's answer for `wallets`, merged (one action kept once). */
function fetchAll(wallets: string[]): Promise<RelayRecord[]> {
  const key = [...wallets].sort().join(",");
  const hit = readCache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.value;
  const value = (async () => {
    const chunks: string[][] = [];
    for (let i = 0; i < wallets.length; i += 100) chunks.push(wallets.slice(i, i + 100));
    const lists = await Promise.all(
      nodes().flatMap((url) =>
        chunks.map((c) =>
          fetch(`${url}/relay?from=${encodeURIComponent(c.join(","))}`)
            .then((r) => (r.ok ? (r.json() as Promise<RelayRecord[]>) : []))
            .catch(() => [] as RelayRecord[]),
        ),
      ),
    );
    const byId = new Map<string, RelayRecord>();
    for (const list of lists) for (const r of Array.isArray(list) ? list : []) if (r?.id && !byId.has(r.id)) byId.set(r.id, r);
    return [...byId.values()];
  })();
  readCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Actions relayed for `wallets`. Each one's text must match its signed hash;
 * with `verify`, the signature must also come from its author (or from a
 * built-in wallet of theirs, `sessions`: key address → owner).
 */
export async function relayedBy(wallets: string[], opts: { verify?: boolean; sessions?: Map<string, string> } = {}): Promise<RelayRecord[]> {
  const wanted = new Set(wallets);
  if (!wanted.size || !nodes().length) return [];
  const out: RelayRecord[] = [];
  for (const r of await fetchAll([...wanted])) {
    if (!wanted.has(r.from) || typeof r.text !== "string" || !relayable(r.text)) continue;
    const m = /^kasette:relay:1:([0-9a-f]{64}):(\d+)$/.exec(r.message ?? "");
    if (!m || m[1] !== (await sha256Hex(r.text))) continue;
    if (opts.verify) {
      const by = await signedBy(r.message, r.signature, r.publicKey);
      if (!by || (by !== r.from && opts.sessions?.get(by) !== r.from)) continue;
    }
    out.push({ ...r, at: Number(m[2]) });
  }
  return out;
}
