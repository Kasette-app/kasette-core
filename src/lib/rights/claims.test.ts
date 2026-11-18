import { describe, expect, it } from "vitest";
import { type RightsClaim, STRIKE_LIMIT, rightsState } from "./claims";

const artist = "kaspatest:qartist";
const holder = "kaspatest:qholder";
const releases = [1, 2, 3, 4].map((i) => ({ key: `release:r${i}`, from: artist }));
const claim = (i: number, from = holder): RightsClaim => ({ txId: `c${i}`, from, at: i, releaseKey: `release:r${i}`, work: "Œuvre", evidence: "ISRC" });

describe("rights claims", () => {
  it("a pending claim disputes the release, a verdict settles it", () => {
    const s = rightsState(releases, [claim(1), claim(2)], [{ claimTxId: "c2", upheld: true, at: 5 }], []);
    expect(s.release.get("release:r1")).toBe("disputed");
    expect(s.release.get("release:r2")).toBe("removed");
    expect(s.release.get("release:r3")).toBe("ok");
    expect(s.strikes.get(artist)).toBe(1);
  });
  it("a rejected claim leaves the release online", () => {
    const s = rightsState(releases, [claim(1)], [{ claimTxId: "c1", upheld: false, at: 5 }], []);
    expect(s.release.get("release:r1")).toBe("ok");
    expect(s.strikes.size).toBe(0);
  });
  it(`blocks a wallet at ${STRIKE_LIMIT} strikes`, () => {
    const s = rightsState(releases, [1, 2, 3].map((i) => claim(i)), [1, 2, 3].map((i) => ({ claimTxId: `c${i}`, upheld: true, at: 9 })), []);
    expect(s.blocked.has(artist)).toBe(true);
  });
  it("ignores self-claims and contests from another wallet", () => {
    const s = rightsState(releases, [claim(1, artist), claim(2)], [], [
      { claimTxId: "c2", from: holder, at: 3, evidence: "x", txId: "x1" },
      { claimTxId: "c2", from: artist, at: 4, evidence: "mon contrat", txId: "x2" },
    ]);
    expect(s.release.get("release:r1")).toBe("ok");
    expect(s.contests.get("c2")!.map((c) => c.txId)).toEqual(["x2"]);
  });
});
