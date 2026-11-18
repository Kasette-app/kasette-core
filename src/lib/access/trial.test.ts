import { describe, expect, it } from "vitest";
import { DAY_MS } from "@/config/constants";
import type { TxReceipt } from "@/lib/kaspa/types";
import { canRequestRefund, inTrialPeriod, trialOf } from "./trial";

const pay = (txId: string, at: number, tier: TxReceipt["tier"] = "STANDARD", action: TxReceipt["action"] = "MINT"): TxReceipt => ({
  txId,
  action,
  tier,
  amountKas: 10,
  from: "kaspatest:me",
  to: "kaspatest:treasury",
  createdAt: at,
  daaScore: 0,
  confirmations: 10,
  status: "confirmed",
});

describe("trial", () => {
  const t0 = Date.UTC(2026, 10, 1);

  it("is the very first subscription, in Standard only", () => {
    expect(trialOf([pay("b", t0 + 40 * DAY_MS, "STANDARD", "RENEW"), pay("a", t0)])?.payTxId).toBe("a");
    expect(trialOf([pay("a", t0, "LOSSLESS")])).toBeNull();
    // A Hi-Fi first subscription, then Standard: no trial.
    expect(trialOf([pay("a", t0, "LOSSLESS"), pay("b", t0 + 40 * DAY_MS)])).toBeNull();
    expect(trialOf([])).toBeNull();
  });

  it("can be refunded during 14 days only", () => {
    const trial = trialOf([pay("a", t0)]);
    expect(canRequestRefund(trial, t0 + 13 * DAY_MS)).toBe(true);
    expect(canRequestRefund(trial, t0 + 14 * DAY_MS)).toBe(true);
    expect(canRequestRefund(trial, t0 + 15 * DAY_MS)).toBe(false);
  });

  it("covers only the period funded by the trial payment", () => {
    const trial = trialOf([pay("a", t0)]);
    expect(inTrialPeriod(trial, t0)).toBe(true);
    expect(inTrialPeriod(trial, t0 + 30 * DAY_MS)).toBe(false);
  });
});
