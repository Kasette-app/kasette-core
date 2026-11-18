/**
 * Listening receipts (roadmap, phase 16, step 6): the listener's built-in
 * wallet signs, once in a while, how long they listened through each node
 * today. The node keeps the receipt and publishes it (GET /stats); the
 * treasury checks each signature and pays hosts by the time they served.
 *
 *   kasette:receipt:1:<node url>:<day>:<seconds>:<time>
 *
 * Signed by the listener, not the node: a node cannot make up listening.
 */
import { sessionEnabled, signWithSession } from "@/lib/kaspa/testnet/sessionWallet";
import { servingNode } from "./nodes";

const KEY = "kasette:receipts";
type Log = Record<string, Record<string, number>>; // day → node → seconds

const read = (): Log => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Log;
  } catch {
    return {};
  }
};
const write = (log: Log) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(log));
  } catch {}
};
const today = () => new Date().toISOString().slice(0, 10);

/** `seconds` of listening, through the node serving media right now. */
export function noteServed(seconds: number) {
  const node = servingNode();
  if (!node || seconds <= 0) return;
  const log = read();
  const day = (log[today()] ??= {});
  day[node] = (day[node] ?? 0) + seconds;
  // Two days kept: yesterday's receipt may still need sending.
  const keep = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  for (const d of Object.keys(log)) if (d < keep) delete log[d];
  write(log);
}

/** Sends today's and yesterday's receipts to their nodes (the latest count replaces the earlier one). */
export async function sendReceipts() {
  if (!sessionEnabled()) return;
  const log = read();
  for (const [day, nodes] of Object.entries(log)) {
    for (const [node, seconds] of Object.entries(nodes)) {
      const message = `kasette:receipt:1:${node}:${day}:${Math.round(seconds)}:${Date.now()}`;
      const signed = await signWithSession(message).catch(() => null);
      if (!signed) return;
      await fetch(`${node}/receipt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, signature: signed.signature, publicKey: signed.publicKey }),
        keepalive: true,
      }).catch(() => {});
    }
  }
}
