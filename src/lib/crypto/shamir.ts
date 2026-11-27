import { tr } from "@/lib/i18n";
/**
 * Shamir secret sharing over GF(256) (roadmap, phase 16, step 5): a track's
 * key is cut into n parts, one per node; any k of them give the key back,
 * fewer give nothing about it. No node holds a key alone.
 *
 * A part travels as text: `s2:<k>:<x>:<gen>:<hex>`, x being the part's number
 * (1–255) and gen the generation of the split (8 hex digits). Every part of
 * one split carries the same generation, so parts of two different splits of
 * the same key can be told apart: a deposit that fails halfway no longer
 * makes the next listener combine parts from two polynomials and decrypt
 * garbage. The payload also carries a 64-bit fingerprint of the key, checked
 * once the parts are put back together.
 *
 * Parts written before this (`s1:<k>:<x>:<hex>`) are still read, without the
 * generation or the fingerprint: older releases keep working.
 */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = v;
    LOG[v] = i;
    // Multiply by the generator 3 in GF(256), AES polynomial (0x11b).
    v ^= (v << 1) ^ (v & 0x80 ? 0x11b : 0);
    v &= 0xff;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);
const div = (a: number, b: number) => (a ? EXP[LOG[a]! + 255 - LOG[b]!]! : 0);

/** `s2` parts are split, `s1` are the older kind; anything else is a whole key. */
const PREFIX = "s2:";
const LEGACY = "s1:";
const MAGIC = "K2:";
const GENERATIONS = /^[0-9a-f]{8}$/;

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const utf8 = (s: string) => new TextEncoder().encode(s);

/** `true` for a part of a split (either kind), `false` for a whole key. */
export const isShare = (value: string) => value.startsWith(PREFIX) || value.startsWith(LEGACY);

/**
 * 64 bits over the key, in two 32-bit halves: long enough that a wrongly put
 * back key is always refused, short enough to stay in the part.
 */
function fingerprint(secret: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const byte of utf8(secret)) {
    a = Math.imul(a ^ byte, 0x01000193) >>> 0;
    b = Math.imul(b ^ byte, 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

const defaultRandom = (len: number) => crypto.getRandomValues(new Uint8Array(len));

/** A fresh generation number: the parts of one deposit all carry it. */
export function newGeneration(random: (len: number) => Uint8Array = defaultRandom): string {
  return hex(random(4));
}

export type SplitOptions = {
  /** Where the random coefficients come from (tests pass a fixed one). */
  random?: (len: number) => Uint8Array;
  /** The generation to stamp, shared by every key of one deposit. */
  gen?: string;
};

/** Cuts `secret` into `n` parts, any `k` of which give it back. */
export function split(secret: string, n: number, k: number, opts: SplitOptions = {}): string[] {
  if (!(k >= 2 && n >= k && n <= 255)) throw new Error(tr("err.invalidSplit"));
  const random = opts.random ?? defaultRandom;
  const gen = opts.gen ?? newGeneration(random);
  if (!GENERATIONS.test(gen)) throw new Error(tr("err.invalidSplit"));
  const payload = utf8(`${MAGIC}${fingerprint(secret)}:${secret}`);
  const shares = Array.from({ length: n }, () => new Uint8Array(payload.length));
  for (let i = 0; i < payload.length; i++) {
    // Polynomial of degree k-1 whose value at 0 is the byte.
    const coeffs = [payload[i]!, ...random(k - 1)];
    for (let s = 0; s < n; s++) {
      const x = s + 1;
      let y = 0;
      for (let c = coeffs.length - 1; c >= 0; c--) y = mul(y, x) ^ coeffs[c]!;
      shares[s]![i] = y;
    }
  }
  return shares.map((b, s) => `${PREFIX}${k}:${s + 1}:${gen}:${hex(b)}`);
}

type Part = { k: number; x: number; data: Uint8Array };
type Group = { k: number; legacy: boolean; points: Map<number, Uint8Array> };

/** Reads one part, checking its shape; null for anything that is not one. */
function parsePart(text: string): (Part & { gen: string; legacy: boolean }) | null {
  const bits = text.split(":");
  const [tag, kk, xx] = bits;
  if (tag === "s2" && bits.length === 5) {
    const payload = bits[4]!;
    const k = Number(kk);
    const x = Number(xx);
    const gen = bits[3]!;
    if (!GENERATIONS.test(gen) || !payload || payload.length % 2) return null;
    if (!(k >= 2 && k <= 255 && x >= 1 && x <= 255)) return null;
    return { k, x, gen, legacy: false, data: unhex(payload) };
  }
  if (tag === "s1" && bits.length === 4) {
    const payload = bits[3]!;
    const k = Number(kk);
    const x = Number(xx);
    if (!payload || payload.length % 2) return null;
    if (!(k >= 2 && k <= 255 && x >= 1 && x <= 255)) return null;
    return { k, x, gen: "", legacy: true, data: unhex(payload) };
  }
  return null;
}

/** The bytes at x = 0 from points that all lie on one polynomial. */
function interpolate(points: [number, Uint8Array][]): Uint8Array | null {
  const len = points[0]?.[1].length ?? 0;
  if (!len || points.some(([, d]) => d.length !== len)) return null;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    let acc = 0;
    for (const [xj, yj] of points) {
      let num = 1;
      let den = 1;
      for (const [xm] of points) {
        if (xm === xj) continue;
        num = mul(num, xm);
        den = mul(den, xm ^ xj);
      }
      acc ^= mul(yj[i]!, div(num, den));
    }
    out[i] = acc;
  }
  return out;
}

const decode = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

/** The key inside a put-back payload, or null if it is not the one announced. */
function unwrap(text: string): string | null {
  if (!text.startsWith(MAGIC)) return null;
  const at = text.indexOf(":", MAGIC.length);
  if (at < 0) return null;
  const secret = text.slice(at + 1);
  return fingerprint(secret) === text.slice(MAGIC.length, at) ? secret : null;
}

/**
 * The secret back from at least k distinct parts (null if there are not
 * enough). Parts are grouped by generation: only parts of the same split are
 * put together, and a damaged part is left out when enough others remain.
 */
export function combine(parts: string[]): string | null {
  const groups = new Map<string, Group>();
  for (const text of parts) {
    const p = parsePart(text);
    if (!p) continue;
    const id = `${p.k}:${p.gen}`;
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { k: p.k, legacy: p.legacy, points: new Map() }));
    group.points.set(p.x, p.data);
  }
  // The fullest split first: an older, half-overwritten one is a last resort.
  const ordered = [...groups.values()].sort((a, b) => b.points.size - a.points.size);
  for (const group of ordered) {
    if (group.points.size < group.k) continue;
    const list = [...group.points] as [number, Uint8Array][];
    // Every part of one split, then the same one part short (a node may have
    // stored something damaged; the fingerprint catches it).
    const attempts: [number, Uint8Array][][] = [list];
    if (list.length > group.k) for (let i = 0; i < list.length; i++) attempts.push(list.filter((_, j) => j !== i));
    for (const points of attempts) {
      const bytes = interpolate(points);
      const text = bytes && decode(bytes);
      if (!text) continue;
      if (group.legacy) return text;
      const secret = unwrap(text);
      if (secret !== null) return secret;
    }
  }
  return null;
}
