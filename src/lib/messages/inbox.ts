/**
 * The inbox (roadmap, phase 14): conversations rebuilt from public, encrypted
 * posts. Only messages to or from `me` are opened; a first message from
 * someone I never wrote to and have not accepted is a request.
 */
import { type MessageKeys, type Sealed, open } from "./crypto";

export type KeyPost = { owner: string; pub: string; at: number };
export type MessagePost = { txId: string; from: string; to: string; at: number; sealed: Sealed };

export type Message = { txId: string; mine: boolean; at: number; text: string };
export type Conversation = { peer: string; name: string; messages: Message[]; request: boolean; last: number };

/** What is sealed in a message: the text and the sender's pseudonym. */
export type MessageBody = { x: string; n: string };

export async function buildInbox(opts: {
  me: string;
  keys: MessageKeys;
  keyPosts: KeyPost[];
  posts: MessagePost[];
  accepted: Set<string>;
  blocked: Set<string>;
}): Promise<Conversation[]> {
  const pubsOf = new Map<string, string[]>();
  for (const k of [...opts.keyPosts].sort((a, b) => b.at - a.at)) pubsOf.set(k.owner, [...(pubsOf.get(k.owner) ?? []), k.pub]);
  const byPeer = new Map<string, Conversation>();
  for (const p of [...opts.posts].sort((a, b) => a.at - b.at)) {
    const mine = p.from === opts.me;
    if (!mine && p.to !== opts.me) continue;
    const peer = mine ? p.to : p.from;
    if (opts.blocked.has(peer)) continue;
    // The peer may have changed keys: try each, newest first.
    let body: MessageBody | null = null;
    for (const pub of pubsOf.get(peer) ?? []) {
      const plain = await open(opts.keys.priv, pub, p.sealed);
      if (plain) {
        try {
          body = JSON.parse(plain) as MessageBody;
        } catch {}
        break;
      }
    }
    if (!body?.x) continue;
    const c = byPeer.get(peer) ?? { peer, name: "", messages: [], request: true, last: 0 };
    c.messages.push({ txId: p.txId, mine, at: p.at, text: body.x });
    if (!mine && body.n) c.name = body.n;
    if (mine) c.request = false;
    c.last = p.at;
    byPeer.set(peer, c);
  }
  for (const c of byPeer.values()) if (opts.accepted.has(c.peer)) c.request = false;
  return [...byPeer.values()].sort((a, b) => b.last - a.last);
}
