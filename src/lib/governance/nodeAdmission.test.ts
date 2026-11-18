import { describe, expect, it } from "vitest";
import { type NodeAnnounce, type NodeVote, nodeBonds, nodeCandidates } from "./nodeAdmission";

const [A, B, C, X] = ["a", "b", "c", "x"].map((c) => `kaspatest:q${c.repeat(61)}`) as [string, string, string, string];
const council = { validators: [A, B, C], quorum: 2 };
const ann = (operator: string, at: number, sompi: number, extra: Partial<NodeAnnounce> = {}): NodeAnnounce => ({ operator, at, sompi, txId: `t${at}`, url: "https://n.example", name: "N", ...extra });
const vote = (voter: string, approve: boolean, at: number, operator = X): NodeVote => ({ voter, operator, approve, at, txId: `v${at}` });

describe("node admission", () => {
  it("needs the bond, then the quorum", () => {
    expect(nodeCandidates([ann(X, 1, 50)], [vote(A, true, 2), vote(B, true, 3)], council, 100)[0]).toMatchObject({ admitted: false, waiting: "bond" });
    expect(nodeCandidates([ann(X, 1, 100)], [vote(A, true, 2)], council, 100)[0]).toMatchObject({ admitted: false, waiting: "votes" });
    expect(nodeCandidates([ann(X, 1, 60), ann(X, 2, 40)], [vote(A, true, 3), vote(B, true, 4)], council, 100)[0]).toMatchObject({ admitted: true, bond: 100 });
  });
  it("counts each member's latest vote, and only members", () => {
    const c = nodeCandidates([ann(X, 1, 100)], [vote(A, true, 2), vote(B, true, 3), vote(B, false, 4), vote(X, true, 5)], council, 100)[0];
    expect(c).toMatchObject({ admitted: false, approvals: [A], refusals: [B] });
  });
  it("lets members in without a vote, and drops withdrawn nodes", () => {
    expect(nodeCandidates([ann(A, 1, 0)], [], council, 100)[0]).toMatchObject({ admitted: true, member: true });
    expect(nodeCandidates([ann(X, 1, 100), ann(X, 2, 0, { off: true, url: undefined })], [vote(A, true, 3), vote(B, true, 4)], council, 100)).toEqual([]);
  });
  it("excludes a node and keeps its bond after quorum X votes", () => {
    const slash = (voter: string, at: number): NodeVote => ({ voter, operator: X, approve: false, slash: true, at, txId: `x${at}` });
    const votes = [vote(A, true, 2), vote(B, true, 3), slash(A, 4), slash(B, 5)];
    expect(nodeCandidates([ann(X, 1, 100)], votes, council, 100)[0]).toMatchObject({ admitted: false, confiscated: true });
    expect(nodeBonds([ann(X, 1, 100)], votes, [], council)).toEqual([{ operator: X, held: 100, state: "confisquée" }]);
  });
  it("gives the bond back once the node is withdrawn", () => {
    const anns = [ann(X, 1, 100), ann(X, 2, 0, { off: true, url: undefined })];
    expect(nodeBonds(anns, [], [], council)[0]).toMatchObject({ held: 100, state: "à rendre" });
    expect(nodeBonds(anns, [], [{ operator: X, sompi: 100, txId: "u", at: 3 }], council)[0]).toMatchObject({ held: 0, state: "rendue" });
    expect(nodeBonds([ann(X, 1, 100)], [], [], council)[0]).toMatchObject({ state: "en jeu" });
  });
});
