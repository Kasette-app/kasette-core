import { describe, expect, it } from "vitest";
import { drawPanel, panelCouncil } from "./panel";
import { tally } from "./quorum";

const vs = "abcdefgh".split("").map((c) => `kaspatest:q${c.repeat(61)}`);

describe("jury draw", () => {
  it("keeps everyone when the list is small", async () => {
    expect(await drawPanel("seed", vs.slice(0, 3), 5)).toEqual(vs.slice(0, 3));
  });
  it("is repeatable and changes with the request", async () => {
    const a = await drawPanel("tx1:block1", vs, 3);
    expect(a).toHaveLength(3);
    expect(await drawPanel("tx1:block1", vs, 3)).toEqual(a);
    const others = await Promise.all(["tx2:b", "tx3:b", "tx4:b", "tx5:b"].map((s) => drawPanel(s, vs, 3)));
    expect(others.some((o) => o.join() !== a.join())).toBe(true);
  });
  it("only jury votes count, with a majority of the jury", async () => {
    const panel = await drawPanel("tx1:block1", vs, 3);
    const outsider = vs.find((v) => !panel.includes(v))!;
    const council = panelCouncil(panel);
    expect(council.quorum).toBe(2);
    const vote = (voter: string, at: number) => ({ requestTxId: "r", voter, approved: true, at, txId: `t${at}` });
    expect(tally([vote(outsider, 1), vote(panel[0]!, 2)], council, () => true).get("r")!.decision).toBeNull();
    expect(tally([vote(panel[0]!, 1), vote(panel[1]!, 2)], council, () => true).get("r")!.decision).not.toBeNull();
  });
});
