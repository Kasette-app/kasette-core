import { describe, expect, it } from "vitest";
import { type Spend, DEFAULT_ACTION_FEE_SOMPI, classifySpend, estimateFeeSompi, mergeSpends, repairSpend, spendingByKind, spendingTotals, typicalActionFee } from "./spendLog";

const hex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");

describe("spending journal", () => {
  it("reads the kind from the payload", () => {
    expect(classifySpend(hex("kasette:msg:1:{}"))).toBe("message");
    expect(classifySpend(hex("kasette:comment:1:{}"))).toBe("comment");
    expect(classifySpend(hex("kasette:tip:1:An artist"))).toBe("tip");
    expect(classifySpend(hex("kasette:profile:1:{}"))).toBe("profile");
    expect(classifySpend(hex("kasette:review:1:{}"))).toBe("report");
    expect(classifySpend(hex("kasette:bond:1"))).toBe("committee");
    expect(classifySpend(hex("something else"))).toBe("other");
  });

  it("does not count the pass nor a top-up", () => {
    expect(classifySpend(hex("kasette:2:MINT:STANDARD:0"))).toBeNull();
    expect(classifySpend(hex("kasette:1:PAY:STANDARD"))).toBeNull();
    expect(classifySpend(hex("kasette:session:1:kaspatest:abc"))).toBeNull();
  });

  it("totals today, the last 30 days and everything", () => {
    const now = new Date(2026, 10, 7, 12).getTime();
    const spends: Spend[] = [
      { at: now - 60_000, sompi: 200_000, kind: "message", to: "", txId: "a" },
      { at: now - 3 * 86_400_000, sompi: 1_000_000, kind: "tip", to: "", txId: "b" },
      { at: now - 40 * 86_400_000, sompi: 500_000, kind: "comment", to: "", txId: "c" },
    ];
    expect(spendingTotals(spends, now)).toEqual({ today: 200_000, month: 1_200_000, all: 1_700_000 });
  });

  it("groups by kind, biggest first", () => {
    const now = Date.now();
    const spends: Spend[] = [
      { at: now, sompi: 200_000, kind: "message", to: "", txId: "a" },
      { at: now, sompi: 300_000, kind: "message", to: "", txId: "b" },
      { at: now, sompi: 1_000_000, kind: "tip", to: "", txId: "c" },
    ];
    expect(spendingByKind(spends)).toEqual([
      { kind: "tip", sompi: 1_000_000 },
      { kind: "message", sompi: 500_000 },
    ]);
  });

  it("averages the fees of messages and comments only", () => {
    const now = Date.now();
    const spends: Spend[] = [
      { at: now, sompi: 180_000, kind: "message", to: "", txId: "a" },
      { at: now, sompi: 220_000, kind: "comment", to: "", txId: "b" },
      { at: now, sompi: 5_000_000, kind: "tip", to: "", txId: "c" },
    ];
    expect(typicalActionFee(spends)).toBe(200_000);
    expect(typicalActionFee([])).toBe(DEFAULT_ACTION_FEE_SOMPI);
  });

  it("estimates the relay fee from the payload size", () => {
    // 100 sompi per gram (measured on mainnet), ~2 100 grams for a self-send with one p2pk input and two outputs.
    expect(estimateFeeSompi("")).toBe(210_000);
    expect(estimateFeeSompi("ab".repeat(300))).toBe(240_000);
    expect(estimateFeeSompi("ab")).toBe(210_100);
  });

  it("repairs entries that stored the self-send amount", () => {
    const base = { at: Date.now(), to: "", txId: "legacy" };
    expect(repairSpend({ ...base, kind: "comment", sompi: 20_000_000 }).sompi).toBe(DEFAULT_ACTION_FEE_SOMPI);
    expect(repairSpend({ ...base, kind: "tip", sompi: 20_000_000 }).sompi).toBe(20_000_000);
    expect(repairSpend({ ...base, kind: "comment", sompi: 2_400, v: 2 }).sompi).toBe(2_400);
  });

  it("a cleared journal does not come back on rehydration", () => {
    const old = { at: 1_000, sompi: 2_500, kind: "comment" as const, to: "", txId: "old" };
    const current = { spends: [], clearedAt: 2_000 } as unknown as Parameters<typeof mergeSpends>[1];
    expect(mergeSpends({ spends: [old], clearedAt: 2_000 }, current).spends).toEqual([]);
    const stillOpen = { spends: [], clearedAt: 0 } as unknown as Parameters<typeof mergeSpends>[1];
    expect(mergeSpends({ spends: [old] }, stillOpen).spends).toHaveLength(1);
  });
});
