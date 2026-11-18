import { describe, expect, it } from "vitest";
import { type ShareSplit, type SplitVote, decodeSplit, encodeSplit, networkPayout, tallySplit, validatorWeights } from "./networkShare";

const addr = (c: string) => `kaspatest:q${c.repeat(61)}`;
const [A, B, C, X] = ["a", "b", "c", "x"].map(addr) as [string, string, string, string];
const council = { validators: [A, B, C], quorum: 2 };
const all = () => true;
const s1: ShareSplit = { validators: 40, treasury: 30, hosts: 20, curators: 10 };
const s2: ShareSplit = { validators: 25, treasury: 25, hosts: 25, curators: 25 };
let n = 0;
const v = (voter: string, split: ShareSplit, at: number): SplitVote => ({ voter, split, at, txId: `s${++n}` });

describe("network share", () => {
  it("encodes and rejects splits that do not add up to 100", () => {
    expect(decodeSplit(encodeSplit(s1))).toEqual(s1);
    expect(decodeSplit("50,30,20,10")).toBeNull();
    expect(decodeSplit("-10,60,30,20")).toBeNull();
  });
  it("adopts a split once k validators back it", () => {
    expect(tallySplit([v(A, s1, 1)], council, all).adopted).toBeNull();
    const t = tallySplit([v(A, s1, 1), v(X, s1, 2), v(C, s1, 3)], council, all);
    expect(t.adopted?.split).toEqual(s1);
    expect(t.proposals[0]!.voters).toEqual([A, C]);
  });
  it("keeps the split in force until another one reaches k", () => {
    const votes = [v(A, s1, 1), v(B, s1, 2), v(A, s2, 3)];
    expect(tallySplit(votes, council, all).adopted?.split).toEqual(s1);
    expect(tallySplit([...votes, v(C, s2, 4)], council, all).adopted?.split).toEqual(s2);
  });
  it("ignores validators without an active pass", () => {
    expect(tallySplit([v(A, s1, 1), v(B, s1, 2)], council, (a) => a !== B).adopted).toBeNull();
  });
});

describe("network payout", () => {
  const D = addr("d");
  it("pays each role by the split and keeps unpaid roles in the treasury", () => {
    const p = networkPayout(1_000, s1, { validators: new Map([[A, 3], [B, 1]]), treasury: D, hosts: [C], curators: [] });
    expect(p.outputs.get(A)).toBe(300);
    expect(p.outputs.get(B)).toBe(100);
    expect(p.outputs.get(D)).toBe(300);
    expect(p.outputs.get(C)).toBe(200);
    expect(p.roles.curators).toEqual({ sompi: 100, reserved: 100 });
  });
  it("weighs validators by decisions taken in the period, equally otherwise", () => {
    const period = { start: 10, end: 20 };
    expect(validatorWeights([{ at: 12, winners: [A, B] }, { at: 15, winners: [A, X] }, { at: 25, winners: [B] }], [A, B, C], period)).toEqual(
      new Map([[A, 2], [B, 1]]),
    );
    expect(validatorWeights([], [A, B], period)).toEqual(new Map([[A, 1], [B, 1]]));
  });
});
