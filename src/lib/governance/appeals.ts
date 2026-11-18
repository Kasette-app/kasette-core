/**
 * Appeals: a decided case (rights claim, reported comment or profile) can be
 * judged a second time, once, by a new jury drawn among the validators who
 * did not sit on the first one. The appeal jury answers the same question
 * (A = uphold the report) and its decision replaces the first.
 *
 *   appeal - `kasette:appeal:1:<case tx id>` sent to the registry by a
 *            subscriber (active pass), within APPEAL_DAYS of the decision.
 *   votes  - the usual `kasette:decision:1:<A|R>:<appeal tx id>:<reason>`.
 *
 * With too few validators (nobody left outside the first jury), an appeal
 * waits: it is heard once the committee has grown.
 */
import type { Decision } from "./quorum";

export const APPEAL_DAYS = 14;
const DAY_MS = 86_400_000;

export type Appeal = { txId: string; caseTxId: string; from: string; at: number; seed: string };

/**
 * The appeal that counts for each case: the first one sent after the case
 * was decided and within APPEAL_DAYS, by someone `canAppeal` accepts.
 */
export function validAppeals(appeals: Appeal[], decisions: Map<string, Decision>, canAppeal: (address: string) => boolean): Map<string, Appeal> {
  const out = new Map<string, Appeal>();
  for (const a of [...appeals].sort((x, y) => x.at - y.at)) {
    if (out.has(a.caseTxId)) continue;
    const d = decisions.get(a.caseTxId);
    if (!d || a.at < d.at || a.at > d.at + APPEAL_DAYS * DAY_MS) continue;
    if (!canAppeal(a.from)) continue;
    out.set(a.caseTxId, a);
  }
  return out;
}

/** Validators who may sit on the appeal jury: everyone but the first jury. */
export const appealPool = (validators: string[], firstJury: string[]): string[] => validators.filter((v) => !firstJury.includes(v));

/** Whether a case can still be appealed at `now`: decided, not appealed, within the window. */
export function appealOpen(decision: Decision | null | undefined, appealed: boolean, now: number): boolean {
  return Boolean(decision) && !appealed && now <= decision!.at + APPEAL_DAYS * DAY_MS;
}
