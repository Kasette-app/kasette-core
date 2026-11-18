import { describe, expect, it } from "vitest";
import { type BondEvent, bondStates, refundsDue } from "./bonds";
import { members } from "./quorum";

const addr = (c: string) => `kaspatest:q${c.repeat(61)}`;
const [A, B, C] = ["a", "b", "c"].map(addr) as [string, string, string];
const ev = (kind: BondEvent["kind"], validator: string, sompi: number): BondEvent => ({ kind, validator, sompi, txId: kind + validator, at: 1 });

describe("validator bonds", () => {
  it("adds deposits and subtracts refunds", () => {
    const s = bondStates([ev("deposit", A, 100), ev("deposit", A, 50), ev("refund", A, 30)], new Set());
    expect(s.get(A)).toMatchObject({ held: 120, active: 120, confiscated: false });
  });
  it("a confiscated bond no longer backs votes and is never refunded", () => {
    const s = bondStates([ev("deposit", A, 100), ev("deposit", B, 100)], new Set([B]));
    expect(s.get(B)).toMatchObject({ held: 100, active: 0, confiscated: true });
    expect(refundsDue(s, [C])).toEqual([s.get(A)]);
  });
  it("a removal vote with confiscation is reported apart from a plain one", () => {
    const start = { validators: [A, B, C], quorum: 2 };
    const r = members(
      start,
      [
        { op: "remove", target: C, voter: A, at: 1, txId: "1", slash: true },
        { op: "remove", target: C, voter: B, at: 2, txId: "2" },
      ],
      () => true,
    );
    expect(r.council.validators).toEqual([A, B, C]);
    expect(r.proposals).toHaveLength(2);
    const done = members(start, [{ op: "remove", target: C, voter: A, at: 1, txId: "1", slash: true }, { op: "remove", target: C, voter: B, at: 2, txId: "2", slash: true }], () => true);
    expect(done.slashed).toEqual(new Set([C]));
  });
});
