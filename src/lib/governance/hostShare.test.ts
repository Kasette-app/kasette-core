import { describe, expect, it } from "vitest";
import { type NodeStats, hostScores, verifiedListening } from "./hostShare";

const nodes = [
  { operator: "opA", url: "https://a" },
  { operator: "opB", url: "https://b" },
  { operator: "opC", url: "https://c" },
];
const st = (served: number, peers: NodeStats["peers"]): NodeStats => ({ served: { "2026-11-02": served, "2026-12-01": 999 }, peers });

describe("host share", () => {
  it("uses what the other nodes saw, and the volume as a bonus", () => {
    const stats = new Map<string, NodeStats>([
      // A says it is perfect about itself: ignored.
      ["https://a", st(300, { "https://a": { "2026-11-02": [10, 10] }, "https://b": { "2026-11-02": [9, 10] }, "https://c": { "2026-11-02": [5, 10] } })],
      ["https://b", st(100, { "https://a": { "2026-11-02": [10, 10] }, "https://c": { "2026-11-02": [6, 10] } })],
      ["https://c", st(0, { "https://a": { "2026-11-02": [8, 10] }, "https://b": { "2026-11-02": [10, 10] } })],
    ]);
    const listening = new Map([["https://a", 300], ["https://b", 100]]);
    const [a, b, c] = hostScores(nodes, stats, "2026-11-01", "2026-12-01", listening);
    expect(a).toMatchObject({ uptime: 0.9, seenBy: 2, served: 300 });
    expect(a!.weight).toBeCloseTo(0.9 * 1.75);
    expect(b).toMatchObject({ uptime: 0.95, served: 100 });
    expect(b!.weight).toBeCloseTo(0.95 * 1.25);
    // Down too often: nothing.
    expect(c).toMatchObject({ uptime: 0.55, weight: 0 });
  });
  it("a single node, seen by no one, counts as available", () => {
    expect(hostScores([nodes[0]!], new Map([["https://a", st(0, {})]]), "2026-11-01", "2026-12-01")[0]).toMatchObject({ uptime: 1, weight: 1 });
  });
  it("counts only receipts signed by the listener, for this node and day, capped", async () => {
    const r = (node: string, day: string, s: number, signer: string) => ({ s, m: `kasette:receipt:1:${node}:${day}:${s}:1`, g: signer, k: "k" });
    const st: NodeStats = {
      served: {},
      peers: {},
      receipts: {
        "2026-11-02": { L1: r("https://a", "2026-11-02", 600, "L1"), L2: r("https://a", "2026-11-02", 99_999, "L2"), L3: r("https://b", "2026-11-02", 600, "L3"), L4: r("https://a", "2026-11-02", 600, "faux") },
        "2026-12-01": { L1: r("https://a", "2026-12-01", 600, "L1") },
      },
    };
    // The fake check: the "signature" is the signer's address.
    const total = await verifiedListening("https://a", st, "2026-11-01", "2026-12-01", async (_m, g) => g);
    // L1: 600; L2: capped at 8 h; L3: another node; L4: signed by someone else; Dec 1: outside.
    expect(total).toBe(600 + 8 * 3600);
  });
});
