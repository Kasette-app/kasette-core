import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Nodes this browser may talk to, best first. */
  nodes: [] as string[],
  /** Nodes that do not answer (set aside, or deliberately broken below). */
  down: new Set<string>(),
  /** `${node} ${release}` → track index → what the node kept. */
  board: new Map<string, Record<string, string>>(),
  /** Nodes that refuse a deposit (to watch a half-finished one). */
  refuseKeys: new Set<string>(),
  /** Nodes that answer late, to watch the listener's waiting time. */
  delay: new Map<string, number>(),
}));

vi.mock("./nodes", () => ({
  candidates: async () => h.nodes.filter((n) => !h.down.has(n)),
  nodeStatuses: async () =>
    h.nodes.map((url) => ({ url, name: url, source: "intégré" as const, up: !h.down.has(url) })),
  setAside: (url: string) => h.down.add(url),
  mediaUrl: (url: string) => url,
  nodeFor: () => h.nodes[0] ?? "",
}));

vi.mock("@/lib/kaspa/testnet/kastle", () => ({
  requireKastle: () => ({ getAccount: async () => ({ publicKey: "pk" }), signMessage: async () => "sig" }),
  kastleSendError: (e: unknown) => e,
}));

vi.mock("@/lib/kaspa/testnet/sessionWallet", () => ({
  NO_SESSION_WALLET: "no wallet",
  signWithSession: async () => ({ publicKey: "pk", signature: "sig" }),
}));

const { depositKeys, requestKey } = await import("./client");
const { split } = await import("@/lib/crypto/shamir");

const permit = { message: "kasette:upload:2:abc:0", signature: "sig", publicKey: "pk" };
const release = `release:${"a".repeat(64)}`;
const key0 = "q3J5c2VjcmV0LWtleS1mb3ItdGVzdGluZy0xMjM0NQ==";
const key1 = "YW5vdGhlci10cmFjay1rZXktZm9yLXRlc3RpbmctMTIzNDU2";

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  h.nodes = ["https://n1.test", "https://n2.test", "https://n3.test"];
  h.down.clear();
  h.refuseKeys.clear();
  h.delay.clear();
  h.board.clear();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    const node = `${url.protocol}//${url.host}`;
    const late = h.delay.get(node);
    if (late) await new Promise((r) => setTimeout(r, late));
    if (h.down.has(node)) throw new Error("ECONNREFUSED");
    const body = JSON.parse(String(init?.body ?? "{}")) as { release: string; keys?: Record<string, string>; index?: number };
    const at = `${node} ${body.release}`;
    if (url.pathname === "/keys") {
      if (h.refuseKeys.has(node)) return json({ error: "Nœud Kasette : erreur 500" }, 500);
      h.board.set(at, { ...(h.board.get(at) ?? {}), ...body.keys });
      return json({ ok: true, tracks: Object.keys(h.board.get(at)!).length });
    }
    if (url.pathname === "/key") {
      const value = h.board.get(at)?.[String(body.index)];
      return value ? json({ key: value }) : json({ error: "Clé inconnue pour ce morceau." }, 404);
    }
    return json({ error: "not found" }, 404);
  });
});

describe("key deposit across nodes", () => {
  it("gives each node one part of every key, never the key itself", async () => {
    await depositKeys(release, { 0: key0, 1: key1 }, permit);
    const gens = new Set<string>();
    for (const node of h.nodes) {
      const kept = h.board.get(`${node} ${release}`)!;
      expect(kept["0"]!.startsWith("s2:2:")).toBe(true);
      expect(kept["0"]).not.toBe(key0);
      expect(kept["1"]!.startsWith("s2:2:")).toBe(true);
      expect(kept["1"]).not.toBe(key1);
      gens.add(kept["0"]!.split(":")[3]!);
      gens.add(kept["1"]!.split(":")[3]!);
    }
    // One deposit, one generation, whatever the number of tracks.
    expect(gens.size).toBe(1);
    // Each node got a different point of the polynomial.
    expect(h.nodes.map((n) => h.board.get(`${n} ${release}`)!["0"]!.split(":")[2])).toEqual(["1", "2", "3"]);
  });

  it("puts the key back from a majority when a node is down", async () => {
    await depositKeys(release, { 0: key0 }, permit);
    h.down.add("https://n3.test");
    await expect(requestKey(release, 0)).resolves.toBe(key0);
  });

  it("answers as soon as enough parts are in, without waiting for a distant node", async () => {
    await depositKeys(release, { 0: key0 }, permit);
    h.delay.set("https://n3.test", 900);
    const t0 = Date.now();
    await expect(requestKey(release, 0)).resolves.toBe(key0);
    expect(Date.now() - t0).toBeLessThan(700);
  });

  it("says plainly when too few parts come back", async () => {
    await depositKeys(release, { 0: key0 }, permit);
    h.down.add("https://n2.test");
    h.down.add("https://n3.test");
    await expect(requestKey(release, 0)).rejects.toThrow(/parts/);
  });

  it("never mixes parts of two deposits", async () => {
    await depositKeys(release, { 0: key0 }, permit);
    // A second deposit that reaches only one node: it now holds a part of a
    // split nobody else joined, the first split is gone from that node.
    h.refuseKeys.add("https://n2.test");
    h.refuseKeys.add("https://n3.test");
    await expect(depositKeys(release, { 0: key0 }, permit)).rejects.toThrow(/1 node\(s\) out of 2/);
    await expect(requestKey(release, 0)).rejects.toThrow(/parts|incompatibles/);
  });

  it("keeps whole keys when there are fewer than three nodes", async () => {
    h.nodes = ["https://n1.test", "https://n2.test"];
    await depositKeys(release, { 0: key0 }, permit);
    for (const node of h.nodes) expect(h.board.get(`${node} ${release}`)!["0"]).toBe(key0);
    await expect(requestKey(release, 0)).resolves.toBe(key0);
  });

  it("refuses a re-split with fewer than three nodes, rather than storing whole keys", async () => {
    h.nodes = ["https://n1.test", "https://n2.test"];
    await expect(depositKeys(release, { 0: key0 }, permit, { requireSplit: true })).rejects.toThrow(/3 reachable nodes/);
    expect(h.board.size).toBe(0);
  });

  it("keeps working when a stale part sits next to a full split", async () => {
    await depositKeys(release, { 0: key0 }, permit);
    // A part of another split, left on one node by an older deposit.
    const stale = split(key0, 3, 2, { gen: "00112233" })[0]!;
    h.board.get(`https://n1.test ${release}`)!["0"] = stale;
    await expect(requestKey(release, 0)).resolves.toBe(key0);
  });
});
