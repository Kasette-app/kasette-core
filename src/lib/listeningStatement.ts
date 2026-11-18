/**
 * The listening statement of a pass period (roadmap, phase 7): whole seconds
 * per artist, as sent to the treasury. Built from this browser's listening
 * log; community tracks resolve to their release key (`release:<txid>`).
 */
import { DAY_MS, SUBSCRIPTION_DAYS } from "@/config/constants";
import { getTrackViewSync } from "@/lib/api/catalogIndex";
import type { AccessPassState, Tier } from "@/lib/kaspa/types";
import { passPeriod } from "@/lib/payouts";
import { type ListeningLog, listeningBetween } from "@/store/listeningStore";

export type PeriodStatement = { period: string; start: number; end: number; tier: Tier; seconds: Record<string, number> };

export const periodKey = (start: number) => new Date(start).toISOString().slice(0, 10);

export function statementFor(log: ListeningLog, tier: Tier, period: { start: number; end: number }): PeriodStatement {
  const seconds: Record<string, number> = {};
  for (const [trackId, s] of Object.entries(listeningBetween(log, period.start, period.end))) {
    const artistId = getTrackViewSync(trackId)?.artistId;
    if (artistId) seconds[artistId] = (seconds[artistId] ?? 0) + Math.round(s);
  }
  return { period: periodKey(period.start), start: period.start, end: period.end, tier, seconds };
}

/** The pass period running now (or the last one, when the pass has expired). */
export const currentStatement = (log: ListeningLog, pass: AccessPassState, now: number) => statementFor(log, pass.tier, passPeriod(pass, now));

/**
 * The last period that has ended, if the pass covered it: the one to report
 * on the next visit when it was not sent yet.
 */
export function endedStatement(log: ListeningLog, pass: AccessPassState, now: number): PeriodStatement | null {
  const current = passPeriod(pass, now);
  const ended = now >= current.end ? current : { start: current.start - SUBSCRIPTION_DAYS * DAY_MS, end: current.start };
  if (ended.start < pass.issuedAt - DAY_MS) return null;
  return statementFor(log, pass.tier, ended);
}
