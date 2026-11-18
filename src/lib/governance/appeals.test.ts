import { describe, expect, it } from "vitest";
import { APPEAL_DAYS, type Appeal, appealOpen, appealPool, validAppeals } from "./appeals";

const DAY = 86_400_000;
const decision = (requestTxId: string, at: number) => ({ requestTxId, approved: true, txId: `d-${requestTxId}`, at });
const appeal = (txId: string, caseTxId: string, at: number, from = "kaspa:sub"): Appeal => ({ txId, caseTxId, from, at, seed: txId });

describe("appeals", () => {
  const decisions = new Map([["c1", decision("c1", 10 * DAY)]]);
  const anyone = () => true;

  it("keeps the first appeal within the window", () => {
    const out = validAppeals([appeal("a2", "c1", 12 * DAY), appeal("a1", "c1", 11 * DAY)], decisions, anyone);
    expect(out.get("c1")?.txId).toBe("a1");
  });

  it("ignores appeals before the decision, after the window, or on undecided cases", () => {
    expect(validAppeals([appeal("a", "c1", 9 * DAY)], decisions, anyone).size).toBe(0);
    expect(validAppeals([appeal("a", "c1", (10 + APPEAL_DAYS) * DAY + 1)], decisions, anyone).size).toBe(0);
    expect(validAppeals([appeal("a", "c2", 11 * DAY)], decisions, anyone).size).toBe(0);
  });

  it("only counts appellants allowed to appeal (active pass)", () => {
    const out = validAppeals([appeal("a1", "c1", 11 * DAY, "kaspa:nopass"), appeal("a2", "c1", 12 * DAY, "kaspa:sub")], decisions, (a) => a === "kaspa:sub");
    expect(out.get("c1")?.txId).toBe("a2");
  });

  it("draws the appeal jury outside the first jury", () => {
    expect(appealPool(["a", "b", "c", "d"], ["a", "c"])).toEqual(["b", "d"]);
    expect(appealPool(["a"], ["a"])).toEqual([]);
  });

  it("tells when a case can still be appealed", () => {
    const d = decision("c1", 10 * DAY);
    expect(appealOpen(d, false, 11 * DAY)).toBe(true);
    expect(appealOpen(d, true, 11 * DAY)).toBe(false);
    expect(appealOpen(d, false, (11 + APPEAL_DAYS) * DAY)).toBe(false);
    expect(appealOpen(null, false, 11 * DAY)).toBe(false);
  });
});
