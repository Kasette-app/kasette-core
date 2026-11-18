import { describe, expect, it } from "vitest";
import { type Vote, members, notByAuthor, parseCouncil, tally, withoutRegistry } from "./quorum";

const addr = (c: string) => `kaspatest:q${c.repeat(61)}`;
const [A, B, C, X] = ["a", "b", "c", "x"].map(addr) as [string, string, string, string];
const council = { validators: [A, B, C], quorum: 2 };
let n = 0;
const vote = (voter: string, approved: boolean, at: number, reason?: string): Vote => ({ requestTxId: "req", voter, approved, at, reason, txId: `tx${++n}` });
const all = () => true;

describe("parseCouncil", () => {
  it("falls back to the single reviewer", () => {
    expect(parseCouncil("", undefined, A)).toEqual({ validators: [A], quorum: 1 });
  });
  it("defaults k to a strict majority and caps it at n", () => {
    expect(parseCouncil(`${A}, ${B},${C},nope`, undefined, X)).toEqual({ validators: [A, B, C], quorum: 2 });
    expect(parseCouncil(`${A},${B}`, "5", X).quorum).toBe(2);
  });
});

describe("tally", () => {
  it("stays pending below k", () => {
    expect(tally([vote(A, true, 1)], council, all).get("req")!.decision).toBeNull();
  });
  it("decides once k validators agree", () => {
    const d = tally([vote(A, true, 1), vote(C, false, 2, "flou"), vote(B, true, 3)], council, all).get("req")!.decision!;
    expect(d.approved).toBe(true);
    expect(d.at).toBe(3);
  });
  it("ignores outsiders and validators without an active pass", () => {
    const t = tally([vote(X, true, 1), vote(B, true, 2), vote(A, true, 3)], council, (a) => a !== B).get("req")!;
    expect(t.decision).toBeNull();
    expect(t.ignored.map((i) => i.why)).toEqual(["not-validator", "no-pass"]);
  });
  it("counts only a validator's latest vote", () => {
    const t = tally([vote(A, true, 1), vote(A, false, 2, "code absent"), vote(B, false, 3, "code absent")], council, all).get("req")!;
    expect(t.decision).toMatchObject({ approved: false, reason: "code absent" });
  });
  it("keeps the first decision final", () => {
    const t = tally([vote(A, true, 1), vote(B, true, 2), vote(A, false, 3), vote(C, false, 4)], council, all).get("req")!;
    expect(t.decision!.approved).toBe(true);
  });
});

describe("members", () => {
  const D = addr("d");
  const start = { validators: [A, B, C], quorum: 2 };
  let m = 0;
  const mv = (op: "add" | "remove", target: string, voter: string, at: number) => ({ op, target, voter, at, txId: `m${++m}` });

  it("lets an address in once a majority of validators agree", () => {
    const one = members(start, [mv("add", D, A, 1)], all);
    expect(one.council.validators).not.toContain(D);
    expect(one.proposals).toEqual([{ op: "add", target: D, votes: [A], needed: 2 }]);
    const two = members(start, [mv("add", D, A, 1), mv("add", D, B, 2)], all);
    expect(two.council).toEqual({ validators: [A, B, C, D], quorum: 3 });
    expect(two.proposals).toEqual([]);
  });
  it("ignores outsiders, votes without a pass and self-removal", () => {
    const r = members(start, [mv("add", D, X, 1), mv("add", D, B, 2), mv("remove", A, A, 3), mv("add", D, C, 4)], (a) => a !== B);
    expect(r.council.validators).toEqual([A, B, C]);
    expect(r.proposals[0]!.votes).toEqual([C]);
  });
  it("removes a validator, whose later votes no longer count", () => {
    const r = members(start, [mv("remove", C, A, 1), mv("remove", C, B, 2), mv("add", D, C, 3)], all);
    expect(r.council).toEqual({ validators: [A, B], quorum: 2 });
    expect(r.proposals).toEqual([]);
  });
});

describe("decisions taken before the committee", () => {
  it("a final decision stands, whatever the committee", () => {
    const committee = { validators: [A, B, C], quorum: 2 };
    const t = tally([{ requestTxId: "req", voter: X, approved: true, at: 1, txId: "old", final: true }, vote(B, false, 2)], committee, () => false).get("req")!;
    expect(t.decision).toMatchObject({ approved: true, txId: "old" });
  });
});

describe("conflicts of interest", () => {
  it("keeps the registry account off a committee", () => {
    expect(withoutRegistry({ validators: [A, B, C], quorum: 3 }, A)).toEqual({ validators: [B, C], quorum: 2 });
    expect(withoutRegistry({ validators: [A], quorum: 1 }, A)).toEqual({ validators: [A], quorum: 1 });
  });
  it("ignores votes on one's own request", () => {
    const votes = [vote(A, true, 1), vote(B, true, 2)];
    const t = tally(notByAuthor(votes, A), { validators: [A, B, C], quorum: 2 }, () => true).get("req")!;
    expect(t.decision).toBeNull();
  });
});
