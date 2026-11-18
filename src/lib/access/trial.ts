/**
 * Trial offer: a wallet's very first subscription, in Standard, can be
 * refunded on request during its first 14 days. Without a request the money
 * is kept and the subscription goes on as usual.
 *
 * The listening of a trial period pays the artists only once the trial is
 * over: refunded, nothing is paid out; kept, it is paid like any other.
 */
import { DAY_MS } from "@/config/constants";
import type { TxReceipt } from "@/lib/kaspa/types";

export const TRIAL_DAYS = 14;

export type Trial = { payTxId: string; from: string; amountKas: number; startedAt: number; endsAt: number };

/** The wallet's trial payment, if its very first subscription was a Standard one. */
export function trialOf(payments: TxReceipt[]): Trial | null {
  const first = payments.filter((p) => p.status === "confirmed").sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!first || first.tier !== "STANDARD" || first.action !== "MINT") return null;
  return { payTxId: first.txId, from: first.from, amountKas: first.amountKas, startedAt: first.createdAt, endsAt: first.createdAt + TRIAL_DAYS * DAY_MS };
}

/** Whether a refund can still be requested at `now`. */
export const canRequestRefund = (trial: Trial | null, now: number) => Boolean(trial && now <= trial.endsAt);

/**
 * Whether listening that started at `periodStart` belongs to the trial's
 * first period (the one the trial payment funded).
 */
export const inTrialPeriod = (trial: Trial | null, periodStart: number) => Boolean(trial && Math.abs(periodStart - trial.startedAt) <= DAY_MS);
