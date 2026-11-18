import { describe, expect, it } from "vitest";
import { combine, isShare, newGeneration, split } from "./shamir";

const key = "q3J5c2VjcmV0LWtleS1mb3ItdGVzdGluZy0xMjM0NQ==";

const genOf = (part: string) => part.split(":")[3]!;
const withGen = (part: string, gen: string) => {
  const [, k, x, , data] = part.split(":");
  return `s2:${k}:${x}:${gen}:${data}`;
};
const damage = (part: string) => {
  const bits = part.split(":");
  const data = bits[4]!;
  bits[4] = (data[0] === "0" ? "1" : "0") + data.slice(1);
  return bits.join(":");
};

describe("Shamir key parts", () => {
  it("gives the key back from any k parts", () => {
    const parts = split(key, 5, 3);
    expect(parts.every(isShare)).toBe(true);
    expect(new Set(parts.map(genOf)).size).toBe(1);
    for (const pick of [[0, 1, 2], [4, 2, 0], [1, 3, 4], [0, 1, 2, 3, 4]]) expect(combine(pick.map((i) => parts[i]!))).toBe(key);
  });

  it("gives nothing with fewer than k parts", () => {
    const parts = split(key, 5, 3);
    expect(combine([parts[0]!, parts[1]!])).toBeNull();
    expect(combine([parts[0]!, parts[0]!, parts[1]!])).toBeNull();
  });

  it("no part looks like the key", () => {
    for (const p of split(key, 3, 3)) expect(p).not.toContain(Buffer.from(key).toString("hex").slice(0, 16));
  });

  it("stamps every key of one deposit with the same generation", () => {
    const gen = newGeneration();
    const a = split(key, 4, 3, { gen });
    const b = split("another-track-key", 4, 3, { gen });
    expect(new Set([...a, ...b].map(genOf))).toEqual(new Set([gen]));
  });

  it("never mixes two splits of the same key", () => {
    const first = split(key, 5, 3);
    const second = split(key, 5, 3);
    expect(genOf(first[0]!)).not.toBe(genOf(second[0]!));
    // Two parts of one split and one of the other: neither split has k parts.
    expect(combine([first[0]!, first[1]!, second[2]!])).toBeNull();
    // The fuller split still gives the key, the older parts are ignored.
    expect(combine([first[0]!, first[1]!, first[2]!, second[3]!, second[4]!])).toBe(key);
  });

  it("refuses parts of another key even when they claim the same generation", () => {
    const parts = split(key, 3, 3);
    const foreign = withGen(split("not-this-key", 3, 3)[2]!, genOf(parts[0]!));
    // Exactly k parts, one of them foreign: the fingerprint catches it.
    expect(combine([parts[0]!, parts[1]!, foreign])).toBeNull();
  });

  it("leaves out a damaged part when enough others remain", () => {
    const parts = split(key, 5, 3);
    const damaged = damage(parts[0]!);
    expect(combine([damaged, ...parts.slice(1)])).toBe(key);
  });

  it("still reads the older s1 parts", () => {
    // "abc" cut 2 of 2 with the coefficients 5, 6, 7.
    expect(combine(["s1:2:1:646464", "s1:2:2:6b6e6d"])).toBe("abc");
    expect(combine(["s1:2:1:646464"])).toBeNull();
    expect(isShare("s1:2:1:646464")).toBe(true);
  });

  it("refuses a part whose payload is not hex", () => {
    const parts = split(key, 3, 2);
    const broken = parts[0]!.slice(0, -2) + "zz";
    expect(combine([broken, parts[1]!])).toBeNull();
  });
});
