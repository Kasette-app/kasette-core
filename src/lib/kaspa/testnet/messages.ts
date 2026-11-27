/**
 * Private messages between users (roadmap, phase 14), end-to-end encrypted
 * (lib/messages/crypto.ts) and carried by the chain like comments: payloads
 * the author sends to themself, signed by their built-in wallet when they
 * have one, so they cost the network fee only and need no Kastle prompt.
 *
 *   kasette:mkey:1:<public key>                   a user's message key
 *   kasette:msg:1:{t: recipient, n: nonce, c: ciphertext}
 *
 * The recipient is visible on chain, the text is not. Readers find messages
 * in the subscribers' histories (authoredPayloads), like comments.
 */
import { type MessageKeys, createMessageKeys, seal } from "@/lib/messages/crypto";
import { type Conversation, type KeyPost, type MessagePost, buildInbox } from "@/lib/messages/inbox";
import { authoredPayloads, postPayload } from "./comments";
import { tr } from "@/lib/i18n";

const MKEY = "kasette:mkey:1:";
const MSG = "kasette:msg:1:";
const KEYS = (owner: string) => `kasette.msgkeys.${owner}`;
const PREFS = (owner: string) => `kasette.msgprefs.${owner}`;

/** This browser's message keys for `owner`, if messaging is on. */
export function messageKeys(owner: string): MessageKeys | null {
  try {
    const raw = localStorage.getItem(KEYS(owner));
    return raw ? (JSON.parse(raw) as MessageKeys) : null;
  } catch {
    return null;
  }
}

/** Turns messaging on: creates the keys and publishes the public one. */
export async function enableMessaging(owner: string): Promise<void> {
  const keys = messageKeys(owner) ?? (await createMessageKeys());
  localStorage.setItem(KEYS(owner), JSON.stringify(keys));
  await postPayload(MKEY + keys.pub);
}

type Prefs = { accepted: string[]; blocked: string[]; seenAt: number; peerSeen?: Record<string, number> };
export function messagePrefs(owner: string): Prefs {
  try {
    return { accepted: [], blocked: [], seenAt: 0, peerSeen: {}, ...(JSON.parse(localStorage.getItem(PREFS(owner)) ?? "{}") as Partial<Prefs>) };
  } catch {
    return { accepted: [], blocked: [], seenAt: 0, peerSeen: {} };
  }
}
export function setMessagePrefs(owner: string, change: Partial<Prefs>) {
  localStorage.setItem(PREFS(owner), JSON.stringify({ ...messagePrefs(owner), ...change }));
}

export type Mailbox = { conversations: Conversation[]; keyOf: Map<string, string> };

/** Public keys and messages written by `wallets`, opened for `owner`. */
export async function loadMailbox(owner: string, wallets: string[]): Promise<Mailbox> {
  const keyPosts: KeyPost[] = [];
  const posts: MessagePost[] = [];
  for (const { txId, from, at, text } of await authoredPayloads([owner, ...wallets], { verify: true })) {
    if (text.startsWith(MKEY)) keyPosts.push({ owner: from, pub: text.slice(MKEY.length), at });
    else if (text.startsWith(MSG)) {
      try {
        const j = JSON.parse(text.slice(MSG.length)) as { t?: string; n?: string; c?: string };
        if (j.t && j.n && j.c) posts.push({ txId, from, to: j.t, at, sealed: { n: j.n, c: j.c } });
      } catch {}
    }
  }
  const keyOf = new Map<string, string>();
  for (const k of [...keyPosts].sort((a, b) => a.at - b.at)) keyOf.set(k.owner, k.pub);
  const keys = messageKeys(owner);
  if (!keys) return { conversations: [], keyOf };
  const prefs = messagePrefs(owner);
  const conversations = await buildInbox({ me: owner, keys, keyPosts, posts, accepted: new Set(prefs.accepted), blocked: new Set(prefs.blocked) });
  return { conversations, keyOf };
}

/** Sends `text` to `to` (whose public key is `toPub`), signed with the sender's pseudonym. */
export async function sendMessage(owner: string, to: string, toPub: string, text: string, name: string): Promise<string> {
  const keys = messageKeys(owner);
  if (!keys) throw new Error(tr("err.turnOnYourMessages"));
  const sealed = await seal(keys.priv, toPub, JSON.stringify({ x: text.slice(0, 500), n: name.slice(0, 40) }));
  return postPayload(MSG + JSON.stringify({ t: to, n: sealed.n, c: sealed.c }));
}

/** Puts backed-up message keys back in this browser. */
export function restoreMessageKeys(owner: string, keys: MessageKeys) {
  localStorage.setItem(KEYS(owner), JSON.stringify(keys));
}
