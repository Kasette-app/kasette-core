/**
 * Rights verification (roadmap, phase 12), on the SoundCloud model without a
 * central entity: a rights holder reports a release with evidence, the
 * release's artist may contest, and a jury of validators (phase 11) decides.
 *
 *   - pending claim : the release stays online, its payouts are frozen;
 *   - upheld claim  : the release is taken down (out of the catalogue, no
 *                     payouts) and its wallet gets a strike;
 *   - rejected claim: everything resumes.
 *
 * At STRIKE_LIMIT strikes a wallet can no longer publish. CIDs cannot be
 * erased from IPFS: a takedown only stops Kasette from listing and serving.
 */

export const STRIKE_LIMIT = 3;

export type RightsClaim = {
  txId: string;
  /** Rights holder (sender). */
  from: string;
  at: number;
  /** Payout key of the reported release: `release:<txId>`. */
  releaseKey: string;
  /** The protected work (title, ISRC…) and the evidence (contract, link). */
  work: string;
  evidence: string;
};

export type Contest = { claimTxId: string; from: string; at: number; evidence: string; txId: string };

export type ClaimVerdict = { claimTxId: string; upheld: boolean; at: number };

export type ReleaseRights = "ok" | "disputed" | "removed";

export type RightsState = {
  release: Map<string, ReleaseRights>;
  /** Upheld claims against each wallet's releases. */
  strikes: Map<string, number>;
  blocked: Set<string>;
  /** Contests that count: sent by the release's own wallet. */
  contests: Map<string, Contest[]>;
};

export function rightsState(
  releases: { key: string; from: string }[],
  claims: RightsClaim[],
  verdicts: ClaimVerdict[],
  contests: Contest[],
): RightsState {
  const owner = new Map(releases.map((r) => [r.key, r.from]));
  const verdictOf = new Map(verdicts.map((v) => [v.claimTxId, v]));
  const release = new Map<string, ReleaseRights>(releases.map((r) => [r.key, "ok" as ReleaseRights]));
  const strikes = new Map<string, number>();
  for (const c of claims) {
    const o = owner.get(c.releaseKey);
    // A claim on an unknown release, or by its own wallet, means nothing.
    if (!o || o === c.from) continue;
    const v = verdictOf.get(c.txId);
    if (!v) {
      if (release.get(c.releaseKey) === "ok") release.set(c.releaseKey, "disputed");
    } else if (v.upheld) {
      release.set(c.releaseKey, "removed");
      strikes.set(o, (strikes.get(o) ?? 0) + 1);
    }
  }
  const blocked = new Set([...strikes].filter(([, n]) => n >= STRIKE_LIMIT).map(([w]) => w));
  const claimRelease = new Map(claims.map((c) => [c.txId, c.releaseKey]));
  const valid = new Map<string, Contest[]>();
  for (const x of contests) {
    const key = claimRelease.get(x.claimTxId);
    if (key && owner.get(key) === x.from) valid.set(x.claimTxId, [...(valid.get(x.claimTxId) ?? []), x]);
  }
  return { release, strikes, blocked, contests: valid };
}
