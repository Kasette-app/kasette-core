/**
 * Decisions without an entity (roadmap, phase 11): k validators out of n must
 * send the same answer for a review to be approved or refused.
 *
 * Rules, all checked by anyone reading the chain:
 *   - only addresses in the council's list vote;
 *   - a validator must hold an active AccessPass, which makes fake accounts
 *     costly and keeps bots out; without one, their votes are set aside;
 *   - a validator's latest vote on a request replaces their earlier one;
 *   - the first side to reach k votes wins, and the decision is then final.
 */
import { ADDRESS_RE } from "@/lib/kaspa/address";

export type Vote = {
  requestTxId: string;
  voter: string;
  approved: boolean;
  reason?: string;
  txId: string;
  at: number;
  /** A decision taken by the reviewer alone, before the committee: final as it is. */
  final?: boolean;
};

export type Council = { validators: string[]; quorum: number };

export type Decision = { requestTxId: string; approved: boolean; reason?: string; txId: string; at: number };

export type Tally = {
  approve: Vote[];
  refuse: Vote[];
  ignored: { vote: Vote; why: "not-validator" | "no-pass" }[];
  decision: Decision | null;
};

const ADDRESS = ADDRESS_RE;

/**
 * Council from public settings: a comma-separated validator list and k.
 * Without a list, the single reviewer address decides alone (phase 6b).
 */
export function parseCouncil(list: string | undefined, k: string | undefined, fallback: string): Council {
  const validators = [...new Set((list ?? "").split(",").map((s) => s.trim()).filter((s) => ADDRESS.test(s)))];
  if (validators.length === 0) return { validators: fallback ? [fallback] : [], quorum: 1 };
  const n = Number.parseInt(k ?? "", 10);
  const quorum = Number.isFinite(n) && n >= 1 ? Math.min(n, validators.length) : Math.floor(validators.length / 2) + 1;
  return { validators, quorum };
}

/** Counts the votes on each request, oldest first. */
export function tally(votes: Vote[], council: Council, hasPass: (address: string) => boolean): Map<string, Tally> {
  const allowed = new Set(council.validators);
  const out = new Map<string, Tally>();
  const latest = new Map<string, Map<string, Vote>>();
  for (const v of [...votes].sort((a, b) => a.at - b.at)) {
    let t = out.get(v.requestTxId);
    if (!t) out.set(v.requestTxId, (t = { approve: [], refuse: [], ignored: [], decision: null }));
    if (v.final && !t.decision) {
      t.decision = { requestTxId: v.requestTxId, approved: v.approved, reason: v.reason, txId: v.txId, at: v.at };
      continue;
    }
    if (!allowed.has(v.voter)) {
      t.ignored.push({ vote: v, why: "not-validator" });
      continue;
    }
    if (!hasPass(v.voter)) {
      t.ignored.push({ vote: v, why: "no-pass" });
      continue;
    }
    if (t.decision) continue;
    let byVoter = latest.get(v.requestTxId);
    if (!byVoter) latest.set(v.requestTxId, (byVoter = new Map()));
    byVoter.set(v.voter, v);
    const current = [...byVoter.values()];
    t.approve = current.filter((x) => x.approved);
    t.refuse = current.filter((x) => !x.approved);
    const winners = t.approve.length >= council.quorum ? t.approve : t.refuse.length >= council.quorum ? t.refuse : null;
    if (winners) {
      const reasons = [...new Set(winners.map((x) => x.reason).filter(Boolean))];
      t.decision = { requestTxId: v.requestTxId, approved: v.approved, reason: reasons.join(" · ") || undefined, txId: v.txId, at: v.at };
    }
  }
  return out;
}

/** A validator's vote to let an address in (`add`) or out (`remove`). */
export type MemberVote = { op: "add" | "remove"; target: string; voter: string; txId: string; at: number; /** Removal that confiscates the bond. */ slash?: boolean };

export type MemberProposal = { op: "add" | "remove"; target: string; votes: string[]; needed: number; slash?: boolean };

/**
 * The validator list over time (phase 11, step 2): it starts from the public
 * list, then an address enters or leaves once k current validators with an
 * active pass have voted for it. k follows the list (a strict majority when
 * no fixed k is set, never more than the list). A validator cannot vote on
 * their own removal, and the last validator cannot be removed.
 */
export function members(initial: Council, votes: MemberVote[], hasPass: (address: string) => boolean, fixedQuorum?: number) {
  const list = new Set(initial.validators);
  const k = () => Math.min(fixedQuorum ?? Math.floor(list.size / 2) + 1, list.size);
  const open = new Map<string, { op: MemberVote["op"]; target: string; slash: boolean; voters: Set<string> }>();
  /** Validators removed with confiscation of their bond. */
  const slashed = new Set<string>();
  for (const v of [...votes].sort((a, b) => a.at - b.at)) {
    if (!ADDRESS.test(v.target) || !list.has(v.voter) || !hasPass(v.voter)) continue;
    if (v.op === "add" ? list.has(v.target) : !list.has(v.target) || v.target === v.voter || list.size === 1) continue;
    const slash = v.op === "remove" && Boolean(v.slash);
    const key = `${v.op}:${v.target}:${slash ? "!" : ""}`;
    const p = open.get(key) ?? { op: v.op, target: v.target, slash, voters: new Set<string>() };
    p.voters.add(v.voter);
    open.set(key, p);
    if (p.voters.size >= k()) {
      if (v.op === "add") list.add(v.target);
      else {
        list.delete(v.target);
        if (p.slash) slashed.add(v.target);
      }
      open.clear(); // the list changed: pending proposals start over
    }
  }
  const council: Council = { validators: [...list], quorum: k() };
  const proposals: MemberProposal[] = [...open.values()].map((p) => ({ op: p.op, target: p.target, votes: [...p.voters], needed: council.quorum, ...(p.slash && { slash: true }) }));
  return { council, proposals, slashed };
}

/**
 * The registry account (it receives requests and holds the bonds) cannot sit
 * on a committee: it could not bond with itself, and would judge its own
 * registry. Alone, it remains the single reviewer of the early days.
 */
export function withoutRegistry(council: Council, registry: string): Council {
  if (council.validators.length <= 1 || !council.validators.includes(registry)) return council;
  const validators = council.validators.filter((v) => v !== registry);
  return { validators, quorum: Math.min(council.quorum, validators.length) };
}

/** Nobody decides on their own request: votes by its author are set aside. */
export const notByAuthor = (votes: Vote[], author: string) => votes.filter((v) => v.voter !== author);
