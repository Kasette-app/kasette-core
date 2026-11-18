/**
 * Entry of Kasette nodes (roadmap, phase 16, step 3). Anyone may offer a
 * node: they announce it on Kaspa with a bond in KAS, and the comité votes.
 *
 * Rules, checked by anyone reading the chain:
 *   - an operator's latest announcement gives their node's addresses; a
 *     withdrawal ("off") takes it out of the list;
 *   - their bond is the sum of KAS sent with their announcements;
 *   - each comité member's latest vote on an operator counts (A or R): a
 *     node is in while at least `quorum` members approve it, so the comité
 *     can also vote a node out later by changing their votes;
 *   - comité members' own nodes are in without a vote or bond (step 1);
 *   - cheating (fake measures, keys handed out, files dropped): a vote "X"
 *     is a refusal that also asks to keep the bond. With `quorum` X votes the
 *     node is out for good and its bond goes to the DAO treasury;
 *   - a node withdrawn and not confiscated gets its bond back, sent by the
 *     registry wallet (`kasette:nodeunbond:1:<operator>`).
 *
 * MVP limit: as for validators, the registry wallet holds the bonds and sends
 * refunds; a covenant should hold them later.
 */

export type NodeAnnounce = { operator: string; txId: string; at: number; sompi: number; off?: boolean; url?: string; sia?: string; name?: string };
export type NodeVote = { voter: string; operator: string; approve: boolean; slash?: boolean; txId: string; at: number };
export type NodeRefund = { operator: string; sompi: number; txId: string; at: number };

export type NodeCandidate = {
  operator: string;
  url: string;
  sia?: string;
  name: string;
  /** Latest announcement. */
  txId: string;
  at: number;
  bond: number;
  approvals: string[];
  refusals: string[];
  /** In the list the site uses. */
  admitted: boolean;
  /** Why it is not (yet): for the « Nœuds » page. */
  waiting?: "bond" | "votes";
  /** Voted out for cheating: the bond is kept. */
  confiscated: boolean;
  member: boolean;
};

export function nodeCandidates(announces: NodeAnnounce[], votes: NodeVote[], council: { validators: string[]; quorum: number }, bondMin: number): NodeCandidate[] {
  const byTime = <T extends { at: number }>(l: T[]) => [...l].sort((a, b) => a.at - b.at);
  const bonds = new Map<string, number>();
  const latest = new Map<string, NodeAnnounce>();
  for (const a of byTime(announces)) {
    bonds.set(a.operator, (bonds.get(a.operator) ?? 0) + a.sompi);
    latest.set(a.operator, a);
  }
  const ballots = tallyBallots(votes, council);
  const out: NodeCandidate[] = [];
  for (const a of latest.values()) {
    if (a.off || !a.url) continue;
    const m = [...(ballots.get(a.operator) ?? new Map<string, "A" | "R" | "X">())];
    const approvals = m.filter(([, v]) => v === "A").map(([v]) => v);
    const refusals = m.filter(([, v]) => v !== "A").map(([v]) => v);
    const confiscated = m.filter(([, v]) => v === "X").length >= council.quorum;
    const member = council.validators.includes(a.operator);
    const bond = bonds.get(a.operator) ?? 0;
    const waiting = member ? undefined : bond < bondMin ? "bond" : approvals.length < council.quorum ? "votes" : undefined;
    out.push({ operator: a.operator, url: a.url, sia: a.sia, name: a.name || "Nœud Kasette", txId: a.txId, at: a.at, bond, approvals, refusals, admitted: !waiting && !confiscated, waiting, member, confiscated });
  }
  return out;
}

/** Each member's latest ballot per operator: A (in), R (out), X (out, bond kept). */
function tallyBallots(votes: NodeVote[], council: { validators: string[] }) {
  const ballots = new Map<string, Map<string, "A" | "R" | "X">>();
  for (const v of [...votes].sort((a, b) => a.at - b.at)) {
    if (!council.validators.includes(v.voter)) continue;
    const m = ballots.get(v.operator) ?? new Map<string, "A" | "R" | "X">();
    m.set(v.voter, v.approve ? "A" : v.slash ? "X" : "R");
    ballots.set(v.operator, m);
  }
  return ballots;
}

export type BondLine = { operator: string; held: number; state: "en jeu" | "à rendre" | "confisquée" | "rendue" };

/** Every node bond: still at stake, to give back (node withdrawn), kept (cheating) or given back. */
export function nodeBonds(announces: NodeAnnounce[], votes: NodeVote[], refunds: NodeRefund[], council: { validators: string[]; quorum: number }): BondLine[] {
  const ballots = tallyBallots(votes, council);
  const lines = new Map<string, { paid: number; off: boolean }>();
  for (const a of [...announces].sort((x, y) => x.at - y.at)) {
    const l = lines.get(a.operator) ?? { paid: 0, off: false };
    l.paid += a.sompi;
    l.off = Boolean(a.off);
    lines.set(a.operator, l);
  }
  return [...lines].flatMap(([operator, l]) => {
    const back = refunds.filter((r) => r.operator === operator).reduce((s, r) => s + r.sompi, 0);
    const held = Math.max(0, l.paid - back);
    const slashed = [...(ballots.get(operator)?.values() ?? [])].filter((v) => v === "X").length >= council.quorum;
    if (l.paid === 0) return [];
    const state: BondLine["state"] = slashed ? "confisquée" : held === 0 ? "rendue" : l.off ? "à rendre" : "en jeu";
    return [{ operator, held, state }];
  });
}
