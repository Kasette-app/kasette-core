/**
 * The network share (roadmap, phase 11): the 15 points taken from the artist
 * share are split between validators, the DAO treasury, hosts and curators.
 * The split is not fixed: validators vote it, and k matching votes from
 * validators with an active pass adopt a split until another one reaches k.
 */
import type { Council } from "./quorum";
import { tr } from "@/lib/i18n";

export const SHARE_ROLES = ["validators", "treasury", "hosts", "curators"] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
export type ShareSplit = Record<ShareRole, number>;

// Getters: each label is read in the language shown at render time.
export const SHARE_LABELS: Record<ShareRole, string> = {
  get validators() { return tr("share.validators"); },
  get treasury() { return tr("share.treasury"); },
  get hosts() { return tr("share.hosts"); },
  get curators() { return tr("share.curators"); },
};

export type SplitVote = { split: ShareSplit; voter: string; txId: string; at: number };

/** Whole percents, none negative, adding up to 100. */
export function validSplit(s: ShareSplit): boolean {
  const v = SHARE_ROLES.map((r) => s[r]);
  return v.every((x) => Number.isInteger(x) && x >= 0 && x <= 100) && v.reduce((a, b) => a + b, 0) === 100;
}

/** Payload body: `v,t,h,c`. */
export const encodeSplit = (s: ShareSplit) => SHARE_ROLES.map((r) => s[r]).join(",");
export function decodeSplit(text: string): ShareSplit | null {
  const n = text.split(",").map((x) => Number(x));
  if (n.length !== SHARE_ROLES.length) return null;
  const s = Object.fromEntries(SHARE_ROLES.map((r, i) => [r, n[i]])) as ShareSplit;
  return validSplit(s) ? s : null;
}

export type SplitTally = {
  /** The split in force, or null while none has been adopted. */
  adopted: { split: ShareSplit; txId: string; at: number } | null;
  /** Splits currently backed, with their validators. */
  proposals: { split: ShareSplit; voters: string[] }[];
  needed: number;
};

export function tallySplit(votes: SplitVote[], council: Council, hasPass: (address: string) => boolean): SplitTally {
  const allowed = new Set(council.validators);
  const latest = new Map<string, SplitVote>();
  let adopted: SplitTally["adopted"] = null;
  for (const v of [...votes].sort((a, b) => a.at - b.at)) {
    if (!allowed.has(v.voter) || !hasPass(v.voter) || !validSplit(v.split)) continue;
    latest.set(v.voter, v);
    const key = encodeSplit(v.split);
    const backers = [...latest.values()].filter((x) => encodeSplit(x.split) === key).length;
    if (backers >= council.quorum && (!adopted || encodeSplit(adopted.split) !== key)) adopted = { split: v.split, txId: v.txId, at: v.at };
  }
  const groups = new Map<string, { split: ShareSplit; voters: string[] }>();
  for (const v of latest.values()) {
    const key = encodeSplit(v.split);
    const g = groups.get(key) ?? { split: v.split, voters: [] };
    g.voters.push(v.voter);
    groups.set(key, g);
  }
  const proposals = [...groups.values()].sort((a, b) => b.voters.length - a.voters.length);
  return { adopted, proposals, needed: council.quorum };
}

/** The network share, in points of the subscription (80 to artists, 10 network, 10 Kasette). */
export const NETWORK_SHARE_POINTS = 10;

export type NetworkRecipients = {
  /** Validators and their weight (decisions they helped take in the period). */
  validators: Map<string, number>;
  treasury?: string;
  /** Hosts: a list paid alike, or Kasette nodes weighed by service (hostShare.ts). */
  hosts: string[] | Map<string, number>;
  curators: string[];
};

export type NetworkPayout = {
  /** What each address receives from the network share, in sompi. */
  outputs: Map<string, number>;
  /** Per role: amount, and what stays in the treasury for lack of a recipient. */
  roles: Record<ShareRole, { sompi: number; reserved: number }>;
};

/**
 * Splits a period's network pool (sompi) by the split in force. Validators
 * share theirs by weight, hosts and curators equally; a role with nobody to
 * pay keeps its amount in the treasury until someone is named.
 */
export function networkPayout(pool: number, split: ShareSplit, to: NetworkRecipients): NetworkPayout {
  const outputs = new Map<string, number>();
  const add = (a: string, v: number) => v > 0 && outputs.set(a, (outputs.get(a) ?? 0) + v);
  const roles = {} as NetworkPayout["roles"];
  for (const role of SHARE_ROLES) {
    const sompi = Math.floor((pool * split[role]) / 100);
    const weights: [string, number][] =
      role === "validators"
        ? [...to.validators].filter(([, w]) => w > 0)
        : role === "treasury"
          ? to.treasury
            ? [[to.treasury, 1]]
            : []
          : role === "hosts" && to.hosts instanceof Map
            ? [...to.hosts].filter(([, w]) => w > 0)
            : (role === "hosts" ? (to.hosts as string[]) : to.curators).map((a): [string, number] => [a, 1]);
    const total = weights.reduce((s, [, w]) => s + w, 0);
    let paid = 0;
    for (const [a, w] of weights) {
      const v = Math.floor((sompi * w) / total);
      add(a, v);
      paid += v;
    }
    roles[role] = { sompi, reserved: sompi - paid };
  }
  return { outputs, roles };
}

/**
 * Validator weights for a period: one point per vote on the winning side of a
 * decision taken in the period. Without any, every validator weighs the same.
 */
export function validatorWeights(
  decisions: { at: number; winners: string[] }[],
  validators: string[],
  period: { start: number; end: number },
): Map<string, number> {
  const w = new Map<string, number>();
  for (const d of decisions) {
    if (d.at < period.start || d.at >= period.end) continue;
    for (const v of d.winners) if (validators.includes(v)) w.set(v, (w.get(v) ?? 0) + 1);
  }
  if (w.size === 0) for (const v of validators) w.set(v, 1);
  return w;
}
