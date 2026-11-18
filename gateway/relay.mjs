/**
 * Relayed actions ("tout compris"): a subscriber's comment, message, profile…
 * is signed by their wallet, not paid. The node checks the subscription and
 * the quota, keeps the signed action, and anchors what it took in batches.
 *
 *   signed message: kasette:relay:1:<sha256 of the payload text>:<time>
 *
 * The payload text is exactly what would have gone on chain (for example
 * `kasette:msg:1:{…}`), so readers handle a relayed action like an on-chain
 * one. The signature travels with it: anyone can check who wrote it, without
 * trusting the node.
 *
 * Pure rules only (no I/O), shared by gateway/server.mjs and its tests.
 */
import { createHash } from "node:crypto";

export const RELAY_PREFIX = "kasette:relay:1:";

/** What a node relays: the payloads readers find through authoredPayloads. */
export const RELAYABLE = ["kasette:comment:1:", "kasette:msg:1:", "kasette:hide:1:", "kasette:mkey:1:", "kasette:profile:1:"];
/** Counted against the monthly quota; the others only against a daily cap (anti-spam). */
export const COUNTED = ["kasette:comment:1:", "kasette:msg:1:"];
/**
 * Comments and messages per calendar month (UTC), by pass tier. FREE: an
 * account without a subscription while access is free (KASETTE_FREE_ACCESS).
 */
export const MONTHLY = { FREE: 200, STANDARD: 500, LOSSLESS: 2000, HIRES: 2000 };
/** Hides, message keys and profile updates per day (FREE: see above). */
export const DAILY_OTHER = 30;
export const DAILY_OTHER_FREE = 10;
/** Longest payload taken (a sealed 500-character message stays well under). */
export const MAX_TEXT = 4000;
/** A signed action is accepted this long after it was signed. */
export const FRESH_MS = 5 * 60_000;

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/** The message a wallet signs to have `text` relayed. */
export const relayMessage = (text, at) => `${RELAY_PREFIX}${sha256(text)}:${at}`;

/** { hash, at } of a relay message, or null. */
export function parseRelayMessage(message) {
  const m = /^kasette:relay:1:([0-9a-f]{64}):(\d+)$/.exec(String(message ?? ""));
  return m ? { hash: m[1], at: Number(m[2]) } : null;
}

/** Why `text` signed as `message` at `now` cannot be relayed, or null. */
export function rejectReason(text, message, now) {
  if (typeof text !== "string" || !text || text.length > MAX_TEXT) return "Contenu invalide.";
  if (!RELAYABLE.some((p) => text.startsWith(p))) return "Ce type d'action n'est pas relayé.";
  const parsed = parseRelayMessage(message);
  if (!parsed) return "Message invalide.";
  if (parsed.hash !== sha256(text)) return "Le contenu ne correspond pas à la signature.";
  if (!(Math.abs(now - parsed.at) < FRESH_MS)) return "Demande expirée : réessaie.";
  return null;
}

const month = (ms) => new Date(ms).toISOString().slice(0, 7);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** What `owner` has used and may still use, given the records already kept. */
export function usage(records, owner, tier, now) {
  const limit = MONTHLY[tier] ?? MONTHLY.STANDARD;
  let counted = 0;
  let other = 0;
  for (const r of records) {
    if (r.from !== owner) continue;
    if (COUNTED.some((p) => r.text.startsWith(p))) {
      if (month(r.at) === month(now)) counted++;
    } else if (day(r.at) === day(now)) other++;
  }
  return { counted, limit, left: Math.max(0, limit - counted), other, otherLeft: Math.max(0, (tier === "FREE" ? DAILY_OTHER_FREE : DAILY_OTHER) - other) };
}

/** Whether `text` still fits in `owner`'s quota. */
export function withinQuota(records, owner, tier, text, now) {
  const u = usage(records, owner, tier, now);
  return COUNTED.some((p) => text.startsWith(p)) ? u.left > 0 : u.otherLeft > 0;
}

/** Root of a batch of record ids, as anchored: sha256 of the sorted ids, comma-joined. */
export const batchRoot = (ids) => sha256([...ids].sort().join(","));
