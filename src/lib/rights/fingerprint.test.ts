import { describe, expect, it } from "vitest";
import { SAME_RECORDING, matches, similarity } from "./fingerprint";

// Deterministic pseudo-random 32-bit items.
function fp(seed: number, n: number): number[] {
  let x = seed >>> 0 || 1;
  return Array.from({ length: n }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x | 0;
  });
}
// Flips `bits` random bits per item: what a lossy re-encode does.
const noisy = (a: number[], bits: number, seed: number) => {
  const r = fp(seed, a.length * bits);
  return a.map((v, i) => {
    let out = v;
    for (let k = 0; k < bits; k++) out ^= 1 << (Math.abs(r[i * bits + k]!) % 32);
    return out | 0;
  });
};

describe("fingerprint comparison", () => {
  const song = fp(42, 400);
  it("recognises a re-encode, even cut at the start", () => {
    expect(similarity(song, noisy(song, 2, 7))).toBeGreaterThan(SAME_RECORDING);
    expect(similarity(song, noisy(song.slice(37), 2, 8))).toBeGreaterThan(SAME_RECORDING);
  });
  it("keeps unrelated recordings apart", () => {
    expect(similarity(song, fp(99, 400))).toBeLessThan(0.65);
  });
  it("lists only the catalogue tracks that match", () => {
    const m = matches(noisy(song, 3, 5), [
      { trackId: "other", fp: fp(1, 400) },
      { trackId: "same", fp: song },
    ]);
    expect(m.map((x) => x.trackId)).toEqual(["same"]);
  });
  it("does not compare fingerprints that are too short", () => {
    expect(similarity(song.slice(0, 10), song.slice(0, 10))).toBe(0);
  });
});
