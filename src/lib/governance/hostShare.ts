/**
 * How the hosts' part of the network share is cut between Kasette nodes
 * (roadmap, phase 16, step 6), from the measures each node publishes on
 * GET /stats (gateway/server.mjs):
 *
 *   - availability: for each node, the median of what the OTHER nodes saw
 *     (share of checks it answered over the period): a node cannot vouch for
 *     itself. Seen by no one (a single node): counted as available;
 *   - listening served: the time listeners signed for in their receipts
 *     (src/lib/gateway/receipts.ts), checked by the treasury, at most
 *     MAX_DAY_SECONDS per listener and day.
 *
 * weight = availability × (1 + its share of the listening served), and
 * nothing under MIN_UPTIME. Being there counts first; serving a lot adds up
 * to double.
 */

export type Receipt = { s: number; m: string; g: string; k: string };
export type NodeStats = { operator?: string | null; served: Record<string, number>; peers: Record<string, Record<string, [number, number]>>; receipts?: Record<string, Record<string, Receipt>> };
export type HostNode = { operator: string; url: string };
export type HostScore = { operator: string; url: string; uptime: number; seenBy: number; served: number; weight: number };

export const MIN_UPTIME = 0.8;
/** Listening counted per listener and day: 8 hours. */
export const MAX_DAY_SECONDS = 8 * 3600;

const inPeriod = (day: string, from: string, to: string) => day >= from && day < to;
const median = (l: number[]) => {
  const s = [...l].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * Seconds of listening a node served in the period, from the receipts whose
 * signature `verify` accepts (it returns the signer's address, or null).
 */
export async function verifiedListening(
  node: string,
  st: NodeStats,
  from: string,
  to: string,
  verify: (message: string, signature: string, publicKey: string) => Promise<string | null>,
): Promise<number> {
  let total = 0;
  for (const [day, byListener] of Object.entries(st.receipts ?? {})) {
    if (!inPeriod(day, from, to)) continue;
    for (const [listener, r] of Object.entries(byListener)) {
      // The message must name this node, this day and this count.
      if (!r.m.startsWith(`kasette:receipt:1:${node}:${day}:${r.s}:`) || (await verify(r.m, r.g, r.k)) !== listener) continue;
      total += Math.min(r.s, MAX_DAY_SECONDS);
    }
  }
  return total;
}

/** `from`/`to`: days as YYYY-MM-DD, `to` excluded. `listening`: verified seconds per node url. */
export function hostScores(nodes: HostNode[], stats: Map<string, NodeStats>, from: string, to: string, listening = new Map<string, number>()): HostScore[] {
  const rows = nodes.map((n) => {
    const views: number[] = [];
    for (const [observer, st] of stats) {
      if (observer === n.url) continue;
      let ok = 0;
      let all = 0;
      for (const [day, [o, c]] of Object.entries(st.peers[n.url] ?? {})) if (inPeriod(day, from, to)) (ok += o), (all += c);
      if (all) views.push(ok / all);
    }
    const served = listening.get(n.url) ?? 0;
    return { ...n, uptime: views.length ? median(views) : 1, seenBy: views.length, served };
  });
  const total = rows.reduce((s, r) => s + r.served, 0);
  return rows.map((r) => ({ ...r, weight: r.uptime < MIN_UPTIME ? 0 : r.uptime * (1 + (total ? r.served / total : 0)) }));
}
