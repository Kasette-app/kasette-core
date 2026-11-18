/**
 * Manual review of ownership proofs (roadmap, phase 6b), carried by the
 * chain since the site has no server: the artist's drafts live in their
 * browser, Kasette's reviewer in another.
 *
 *   request  - the artist sends 0.2 KAS of test to the reviewer address,
 *              payload `kasette:review:1:{json}` (code, profile link,
 *              release title and artists).
 *   decision - the reviewer, signed in with the reviewer wallet, answers
 *              with a transaction to the artist (the 0.2 KAS go back),
 *              payload `kasette:decision:1:<A|R>:<request tx id>:<reason>`.
 *
 * Only decisions sent from the reviewer address count, so nobody else can
 * approve a release.
 *
 * Phase 11 (validators): with NEXT_PUBLIC_KASETTE_VALIDATORS set, each
 * validator votes with the same payload sent to the reviewer address (now a
 * public registry), and a decision needs k matching votes from validators
 * holding an active AccessPass (lib/governance/quorum.ts).
 *
 * The list itself changes on chain (step 2): `kasette:member:1:<+|->:<address>`
 * sent to the registry is a validator's vote to let an address in or out.
 * `kasette:split:1:<v>,<t>,<h>,<c>` is a vote on how the network share is
 * split (lib/governance/networkShare.ts).
 *
 * Bonds (lib/governance/bonds.ts): `kasette:bond:1` sends a validator's
 * deposit to the registry; `kasette:unbond:1:<address>` from the registry
 * gives it back; `kasette:member:1:!:<address>` votes a removal that
 * confiscates it.
 *
 * Jury (lib/governance/panel.ts): each request is decided by a jury of
 * validators drawn from its transaction id and accepting block hash; only
 * the jury's votes count.
 *
 * Rights (phase 12, lib/rights/claims.ts): `kasette:rights:1:{json}` reports
 * a release, `kasette:contest:1:{json}` is the artist's answer; a jury
 * decides with the same `kasette:decision:1` votes (A = claim upheld).
 *
 * A request may also claim a catalogue artist (`claim`): once approved, it
 * becomes that artist's entry in the payout registry (`artistRegistry`),
 * naming the wallets that receive their share.
 */
import { SUBSCRIPTION_COVENANT_ADDRESS } from "@/config/constants";
import { type Appeal, appealPool, validAppeals } from "@/lib/governance/appeals";
import { type Candidate, type CandidateEvent, decodeCandidacy, encodeCandidacy, openCandidates } from "@/lib/governance/candidates";
import { drawPanel, panelCouncil } from "@/lib/governance/panel";
import { type Contest, type RightsClaim, type RightsState, rightsState } from "@/lib/rights/claims";
import { type BondEvent, type BondState, bondStates, refundsDue } from "@/lib/governance/bonds";
import { type ShareSplit, type SplitTally, type SplitVote, decodeSplit, encodeSplit, tallySplit, validSplit } from "@/lib/governance/networkShare";
import { type Council, type Decision, type MemberProposal, type MemberVote, type Tally, type Vote, members, notByAuthor, parseCouncil, tally, withoutRegistry } from "@/lib/governance/quorum";
import { KaspaError } from "../types";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { isAddress } from "../address";

/** Kasette's reviewer wallet (public address); defaults to the payment address. */
export const REVIEWER_ADDRESS: string = process.env.NEXT_PUBLIC_KASETTE_REVIEWER_ADDRESS || SUBSCRIPTION_COVENANT_ADDRESS;
/** Who decides: the validator list and k (public settings). */
export const COUNCIL: Council = withoutRegistry(
  parseCouncil(process.env.NEXT_PUBLIC_KASETTE_VALIDATORS, process.env.NEXT_PUBLIC_KASETTE_QUORUM, REVIEWER_ADDRESS),
  REVIEWER_ADDRESS,
);
const SOLO = COUNCIL.validators.length === 1 && COUNCIL.validators[0] === REVIEWER_ADDRESS;
const FIXED_QUORUM = Number.parseInt(process.env.NEXT_PUBLIC_KASETTE_QUORUM ?? "", 10) || undefined;
const MEMBER = "kasette:member:1:";
const SPLIT = "kasette:split:1:";
const BOND = "kasette:bond:1";
const RIGHTS = "kasette:rights:1:";
const CONTEST = "kasette:contest:1:";
const CREPORT = "kasette:creport:1:";
const PREPORT = "kasette:preport:1:";
const APPEAL = "kasette:appeal:1:";

/** A report against a public comment (phase 13), decided by a jury: A = remove it. */
export type CommentReport = { txId: string; from: string; at: number; commentTxId: string; why: string; seed: string };

/** A report against a public profile (pseudonym, photo), decided by a jury: A = remove it. */
export type ProfileReport = { txId: string; from: string; at: number; wallet: string; why: string; seed: string };
/** Validators drawn per request (everyone when the list is smaller). */
export const JURY_SIZE = Number.parseInt(process.env.NEXT_PUBLIC_KASETTE_JURY_SIZE ?? "", 10) || 5;
const UNBOND = "kasette:unbond:1:";
/** Bond a validator must hold for their votes to count (0 turns the rule off). */
export const BOND_MIN_SOMPI = Math.round(Number(process.env.NEXT_PUBLIC_KASETTE_VALIDATOR_BOND_KAS ?? "100") * 100_000_000) || 0;
const SOMPI = 20_000_000;
const REQUEST = "kasette:review:1:";
const DECISION = "kasette:decision:1:";

export type ReviewRequest = {
  txId: string;
  /** Artist wallet (sender). */
  from: string;
  at: number;
  code: string;
  profileUrl: string;
  title: string;
  artists: string[];
  /** Claim of a catalogue artist: who receives their payouts, in percent. */
  claim?: { artistId: string; splits: Split[] };
  /** Seed of the jury draw: request tx id and accepting block hash. */
  seed?: string;
};

export type Split = { address: string; percent: number };

export type ReviewDecision = { requestTxId: string; approved: boolean; reason?: string; txId: string; at: number };

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { script_public_key_address?: string | null; amount: number }[] | null;
  accepting_block_hash?: string | null;
};

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}
const when = (tx: ApiTx) => tx.accepting_block_time ?? tx.block_time ?? 0;

async function send(to: string, payload: string, sompi = SOMPI): Promise<string> {
  if (!isAddress(REVIEWER_ADDRESS)) {
    throw new KaspaError("NOT_IMPLEMENTED", "Adresse de revue Kasette non configurée (NEXT_PUBLIC_KASETTE_REVIEWER_ADDRESS).");
  }
  try {
    const txId = await requireKastle().sendKaspa(to, sompi, { payload: toHex(payload) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Artist side: asks Kasette to check the code on a profile. */
export function requestReview(r: Omit<ReviewRequest, "txId" | "from" | "at">): Promise<string> {
  const body = JSON.stringify({
    c: r.code,
    p: r.profileUrl,
    t: r.title.slice(0, 120),
    a: r.artists.slice(0, 5),
    ...(r.claim && { id: r.claim.artistId, sp: r.claim.splits.map((s) => [s.address, s.percent]) }),
  });
  return send(REVIEWER_ADDRESS, REQUEST + body);
}

/**
 * Reviewer side: approves or refuses a request. Alone, the reviewer answers
 * the artist directly; in a council, the vote goes to the public registry.
 */
export function decideReview(request: ReviewRequest, approved: boolean, reason = "", alone = SOLO): Promise<string> {
  return send(alone ? request.from : REVIEWER_ADDRESS, `${DECISION}${approved ? "A" : "R"}:${request.txId}:${reason.replace(/\s+/g, " ").slice(0, 200)}`);
}

/** Validator side: votes to let an address in or out of the list. */
export function voteMember(op: MemberVote["op"], target: string, slash = false): Promise<string> {
  if (!isAddress(target)) throw new KaspaError("NOT_IMPLEMENTED", "Adresse Kaspa invalide pour ce réseau.");
  return send(REVIEWER_ADDRESS, `${MEMBER}${op === "add" ? "+" : slash ? "!" : "-"}:${target}`);
}

/** Rights holder side: reports a release, with the work and the evidence. */
export function reportRights(releaseKey: string, work: string, evidence: string): Promise<string> {
  return send(REVIEWER_ADDRESS, RIGHTS + JSON.stringify({ r: releaseKey, w: work.slice(0, 160), e: evidence.slice(0, 300) }));
}

/** Artist side: answers a claim on their release with their own evidence. */
export function contestClaim(claimTxId: string, evidence: string): Promise<string> {
  return send(REVIEWER_ADDRESS, CONTEST + JSON.stringify({ c: claimTxId, e: evidence.slice(0, 300) }));
}

/** Anyone: reports a public profile (pseudonym or photo) to the validators. */
export function reportProfile(wallet: string, why: string): Promise<string> {
  return send(REVIEWER_ADDRESS, PREPORT + JSON.stringify({ w: wallet, r: why.slice(0, 200) }));
}

/** Anyone: reports a public comment to the validators. */
export function reportComment(commentTxId: string, why: string): Promise<string> {
  return send(REVIEWER_ADDRESS, CREPORT + JSON.stringify({ c: commentTxId, w: why.slice(0, 200) }));
}

/** Jury side: upholds or rejects a rights claim (a vote, sent to the registry). */
export function voteClaim(claimTxId: string, upheld: boolean, reason = ""): Promise<string> {
  return send(REVIEWER_ADDRESS, `${DECISION}${upheld ? "A" : "R"}:${claimTxId}:${reason.replace(/s+/g, " ").slice(0, 200)}`);
}

/** A subscriber applies to the committee with a short note (null withdraws). */
export function applyToCommittee(note: string | null): Promise<string> {
  return send(REVIEWER_ADDRESS, encodeCandidacy(note));
}

/** A subscriber appeals a decided case (lib/governance/appeals.ts): a new jury judges it again. */
export function appealCase(caseTxId: string): Promise<string> {
  return send(REVIEWER_ADDRESS, APPEAL + caseTxId);
}

/** Validator side: deposits (or tops up) their bond with the registry. */
export function depositBond(kas: number): Promise<string> {
  if (!(kas > 0)) throw new KaspaError("NOT_IMPLEMENTED", "Montant de caution invalide.");
  return send(REVIEWER_ADDRESS, BOND, Math.round(kas * 100_000_000));
}

/** Registry side: gives a former validator their bond back. */
export function refundBond(validator: string, sompi: number): Promise<string> {
  return send(validator, UNBOND + validator, sompi);
}

/** Validator side: votes a split of the network share (percents adding up to 100). */
export function voteSplit(split: ShareSplit): Promise<string> {
  if (!validSplit(split)) throw new KaspaError("NOT_IMPLEMENTED", "La répartition doit faire 100 % en nombres entiers.");
  return send(REVIEWER_ADDRESS, SPLIT + encodeSplit(split));
}

export type ReviewList = {
  requests: ReviewRequest[];
  decisions: ReviewDecision[];
  tallies: Map<string, Tally>;
  /** The validator list as it stands after every membership vote. */
  council: Council;
  proposals: MemberProposal[];
  /** Rights claims (phase 12) and the artists' contests. */
  claims: RightsClaim[];
  contests: Contest[];
  /** Reports against public comments (phase 13). */
  commentReports: CommentReport[];
  /** Reports against public profiles (pseudonym, photo). */
  profileReports: ProfileReport[];
  /** Validators drawn for each request or claim. */
  juries: Map<string, string[]>;
  /** The network share split in force and the splits being voted. */
  share: SplitTally;
  /**
   * Appeals per case tx id: the appeal, its jury (empty while nobody outside
   * the first jury can sit), its votes, and the first decision it may replace.
   */
  appeals: Map<string, { appeal: Appeal; jury: string[]; tally?: Tally; first: Decision }>;
  /** Open candidacies, and whether each candidate holds an active pass. */
  candidates: (Candidate & { pass: boolean })[];
  /** Bonds per validator, the minimum to vote, and bonds to give back. */
  bonds: Map<string, BondState>;
  bondMin: number;
  refunds: BondState[];
};

/**
 * Every request and vote seen by the reviewer address, and the decisions
 * they reach. `activePass` tells whether a validator holds an active pass.
 */
export async function listReviews(activePass: (address: string) => Promise<boolean> = async () => true): Promise<ReviewList> {
  const txs = (await fullTransactions<ApiTx>(REVIEWER_ADDRESS)).filter((tx) => tx.is_accepted);
  const requests: ReviewRequest[] = [];
  const votes: Vote[] = [];
  const memberVotes: MemberVote[] = [];
  const splitVotes: SplitVote[] = [];
  const bondEvents: BondEvent[] = [];
  const claims: (RightsClaim & { seed: string })[] = [];
  const contests: Contest[] = [];
  const commentReports: CommentReport[] = [];
  const profileReports: ProfileReport[] = [];
  const appealTxs: Appeal[] = [];
  const candidateEvents: CandidateEvent[] = [];
  for (const tx of txs) {
    const t = text(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    if (!t || !from) continue;
    if (t.startsWith(REQUEST)) {
      try {
        const j = JSON.parse(t.slice(REQUEST.length)) as { c?: string; p?: string; t?: string; a?: string[]; id?: string; sp?: [string, number][] };
        const splits = (j.sp ?? []).filter(([a, p]) => isAddress(a) && p > 0).map(([address, percent]) => ({ address, percent }));
        const claim = j.id && splits.length && Math.round(splits.reduce((s, x) => s + x.percent, 0)) === 100 ? { artistId: j.id, splits } : undefined;
        if (j.c && j.p) {
          requests.push({ txId: tx.transaction_id, seed: `${tx.transaction_id}:${tx.accepting_block_hash ?? ""}`, from, at: when(tx), code: j.c, profileUrl: j.p, title: j.t ?? "", artists: j.a ?? [], ...(claim && { claim }) });
        }
      } catch {}
    } else if (t.startsWith(RIGHTS)) {
      try {
        const j = JSON.parse(t.slice(RIGHTS.length)) as { r?: string; w?: string; e?: string };
        if (j.r?.startsWith("release:") && j.e) {
          claims.push({ txId: tx.transaction_id, seed: `${tx.transaction_id}:${tx.accepting_block_hash ?? ""}`, from, at: when(tx), releaseKey: j.r, work: j.w ?? "", evidence: j.e });
        }
      } catch {}
    } else if (t.startsWith(PREPORT)) {
      try {
        const j = JSON.parse(t.slice(PREPORT.length)) as { w?: string; r?: string };
        if (j.w) profileReports.push({ txId: tx.transaction_id, from, at: when(tx), wallet: j.w, why: j.r ?? "", seed: `${tx.transaction_id}:${tx.accepting_block_hash ?? ""}` });
      } catch {}
    } else if (t.startsWith(CREPORT)) {
      try {
        const j = JSON.parse(t.slice(CREPORT.length)) as { c?: string; w?: string };
        if (j.c) commentReports.push({ txId: tx.transaction_id, from, at: when(tx), commentTxId: j.c, why: j.w ?? "", seed: `${tx.transaction_id}:${tx.accepting_block_hash ?? ""}` });
      } catch {}
    } else if (t.startsWith(CONTEST)) {
      try {
        const j = JSON.parse(t.slice(CONTEST.length)) as { c?: string; e?: string };
        if (j.c && j.e) contests.push({ claimTxId: j.c, from, at: when(tx), evidence: j.e, txId: tx.transaction_id });
      } catch {}
    } else if (t === BOND && from !== REVIEWER_ADDRESS) {
      const sompi = (tx.outputs ?? []).filter((o) => o.script_public_key_address === REVIEWER_ADDRESS).reduce((s, o) => s + o.amount, 0);
      if (sompi > 0) bondEvents.push({ kind: "deposit", validator: from, sompi, txId: tx.transaction_id, at: when(tx) });
    } else if (t.startsWith(UNBOND) && from === REVIEWER_ADDRESS) {
      const validator = t.slice(UNBOND.length);
      const sompi = (tx.outputs ?? []).filter((o) => o.script_public_key_address === validator).reduce((s, o) => s + o.amount, 0);
      if (sompi > 0) bondEvents.push({ kind: "refund", validator, sompi, txId: tx.transaction_id, at: when(tx) });
    } else if (t.startsWith(SPLIT)) {
      const split = decodeSplit(t.slice(SPLIT.length));
      if (split) splitVotes.push({ split, voter: from, txId: tx.transaction_id, at: when(tx) });
    } else if (t.startsWith(MEMBER)) {
      const [sign, ...rest] = t.slice(MEMBER.length).split(":");
      if (sign === "+" || sign === "-" || sign === "!") {
        memberVotes.push({ op: sign === "+" ? "add" : "remove", target: rest.join(":"), voter: from, txId: tx.transaction_id, at: when(tx), ...(sign === "!" && { slash: true }) });
      }
    } else if (decodeCandidacy(t) !== undefined && from !== REVIEWER_ADDRESS) {
      candidateEvents.push({ address: from, note: decodeCandidacy(t)!, txId: tx.transaction_id, at: when(tx) });
    } else if (t.startsWith(APPEAL)) {
      const caseTxId = t.slice(APPEAL.length).trim();
      if (/^[0-9a-f]{64}$/.test(caseTxId)) appealTxs.push({ txId: tx.transaction_id, caseTxId, from, at: when(tx), seed: `${tx.transaction_id}:${tx.accepting_block_hash ?? ""}` });
    } else if (t.startsWith(DECISION)) {
      const [verdict, requestTxId, ...reason] = t.slice(DECISION.length).split(":");
      if ((verdict === "A" || verdict === "R") && requestTxId) {
        // Sent by the reviewer to the artist (a committee vote only goes to the registry):
        // a decision taken alone, before any committee, which stays final.
        const final = from === REVIEWER_ADDRESS && (tx.outputs ?? []).some((o) => o.script_public_key_address && o.script_public_key_address !== REVIEWER_ADDRESS);
        votes.push({ requestTxId, voter: from, approved: verdict === "A", reason: reason.join(":") || undefined, txId: tx.transaction_id, at: when(tx), ...(final && { final }) });
      }
    }
  }
  // Everyone who ever was a validator: the initial list and every address voted in.
  const known = new Set([...COUNCIL.validators, ...memberVotes.map((v) => v.target)]);
  const voters = [...new Set([...votes, ...memberVotes, ...splitVotes].map((v) => v.voter).filter((v) => known.has(v)))];
  // Appellants need an active pass too (it keeps appeals from being free spam).
  for (const a of appealTxs) if (!voters.includes(a.from)) voters.push(a.from);
  for (const c of candidateEvents) if (!voters.includes(c.address)) voters.push(c.address);
  const passes = new Map(await Promise.all(voters.map(async (v) => [v, await activePass(v).catch(() => false)] as const)));
  // The reviewer alone, as in phase 6b, needs no pass while nobody else is in.
  // A vote counts with an active pass and a bond of at least BOND_MIN_SOMPI.
  // Confiscations are known only after the membership votes; a validator
  // removed that way is out of the list, so their later votes do not count.
  let bonds = bondStates(bondEvents, new Set());
  const has = (a: string, size: number) =>
    (SOLO && size === 1 && a === REVIEWER_ADDRESS) || ((passes.get(a) ?? false) && (bonds.get(a)?.active ?? 0) >= BOND_MIN_SOMPI);
  let size = COUNCIL.validators.length;
  const voted = members(COUNCIL, memberVotes, (a) => has(a, size), FIXED_QUORUM);
  // Voted in or not, the registry account never sits on a committee.
  const council = withoutRegistry(voted.council, REVIEWER_ADDRESS);
  const { proposals, slashed } = voted;
  size = council.validators.length;
  bonds = bondStates(bondEvents, slashed);
  // Each request has its own jury; only the jury's votes count for it.
  const juries = new Map<string, string[]>();
  const tallies = new Map<string, Tally>();
  await Promise.all(
    [...requests, ...claims, ...commentReports, ...profileReports].map(async (r) => {
      const jury = await drawPanel(r.seed ?? r.txId, council.validators, JURY_SIZE);
      juries.set(r.txId, jury);
      const t = tally(
        // Nobody decides on their own request (the reviewer alone included).
        notByAuthor(votes.filter((v) => v.requestTxId === r.txId), r.from),
        jury.length === council.validators.length ? council : panelCouncil(jury, FIXED_QUORUM),
        (a) => has(a, size),
      ).get(r.txId);
      if (t) tallies.set(r.txId, t);
    }),
  );
  // Appeals: only on reports judged by a jury (rights, comments, profiles).
  const appealable = new Set([...claims, ...commentReports, ...profileReports].map((r) => r.txId));
  const firstDecisions = new Map([...tallies].flatMap(([id, x]) => (x.decision && appealable.has(id) ? [[id, x.decision] as const] : [])));
  const appeals: ReviewList["appeals"] = new Map();
  await Promise.all(
    [...validAppeals(appealTxs, firstDecisions, (a) => passes.get(a) ?? false)].map(async ([caseTxId, appeal]) => {
      const first = firstDecisions.get(caseTxId)!;
      const pool = appealPool(council.validators, juries.get(caseTxId) ?? []);
      const jury = pool.length ? await drawPanel(appeal.seed, pool, JURY_SIZE) : [];
      const author = [...claims, ...commentReports, ...profileReports].find((r) => r.txId === caseTxId)?.from ?? "";
      const t = jury.length
        ? tally(
            notByAuthor(
              votes.filter((v) => v.requestTxId === appeal.txId),
              author,
            ).filter((v) => v.voter !== appeal.from),
            panelCouncil(jury, FIXED_QUORUM),
            (a) => has(a, size),
          ).get(appeal.txId)
        : undefined;
      appeals.set(caseTxId, { appeal, jury, ...(t && { tally: t }), first });
      // Read like any case: the appeal's jury and votes under its own tx id.
      juries.set(appeal.txId, jury);
      if (t) tallies.set(appeal.txId, t);
      // The appeal jury's decision replaces the first one, under the case's id.
      if (t?.decision) tallies.set(caseTxId, { ...tallies.get(caseTxId)!, decision: { ...t.decision, requestTxId: caseTxId } });
    }),
  );
  const appealIds = new Set([...appeals.values()].map((x) => x.appeal.txId));
  const decisions = [...tallies].flatMap(([id, x]) => (x.decision && !appealIds.has(id) ? [x.decision] : []));
  return { requests: requests.sort((a, b) => b.at - a.at), decisions: decisions.sort((a, b) => b.at - a.at), tallies, juries, claims: claims.sort((a, b) => b.at - a.at), contests, commentReports, profileReports, council, proposals, share: tallySplit(splitVotes, council, (a) => has(a, size)),
    appeals,
    candidates: openCandidates(candidateEvents, council.validators).map((c) => ({ ...c, pass: passes.get(c.address) ?? false })),
    bonds,
    bondMin: BOND_MIN_SOMPI,
    refunds: refundsDue(bonds, council.validators),
  };
}

/** Latest decision on a request, or null while it is pending. */
export async function decisionFor(requestTxId: string): Promise<ReviewDecision | null> {
  return (await listReviews()).decisions.find((d) => d.requestTxId === requestTxId) ?? null;
}

export type RegistryEntry = { artistId: string; splits: Split[]; claimTxId: string; decisionTxId: string; at: number };

/**
 * Payout registry: for each catalogue artist, the splits of their latest
 * approved claim (a later approved claim replaces an earlier one).
 */
export function artistRegistry({ requests, decisions }: { requests: ReviewRequest[]; decisions: ReviewDecision[] }): Map<string, RegistryEntry> {
  const out = new Map<string, RegistryEntry>();
  const latestDecision = (txId: string) => decisions.find((d) => d.requestTxId === txId);
  for (const r of [...requests].sort((a, b) => a.at - b.at)) {
    const d = latestDecision(r.txId);
    if (!r.claim || !d?.approved) continue;
    const prev = out.get(r.claim.artistId);
    if (!prev || prev.at <= d.at) out.set(r.claim.artistId, { artistId: r.claim.artistId, splits: r.claim.splits, claimTxId: r.txId, decisionTxId: d.txId, at: d.at });
  }
  return out;
}

/** Rights state of the registered releases (phase 12), from a review list. */
export function rightsOf(list: Pick<ReviewList, "claims" | "contests" | "tallies">, releases: { key: string; from: string }[]): RightsState {
  const verdicts = list.claims.flatMap((c) => {
    const d = list.tallies.get(c.txId)?.decision;
    return d ? [{ claimTxId: c.txId, upheld: d.approved, at: d.at }] : [];
  });
  return rightsState(releases, list.claims, verdicts, list.contests);
}
