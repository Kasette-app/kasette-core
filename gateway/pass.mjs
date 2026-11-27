/**
 * AccessPass check for the gateway: the same rule as the site
 * (src/lib/kaspa/testnet/pass.ts, findPass). A transaction only counts as a
 * pass if its output 1 is the covenant script for that exact state (holder,
 * tier, expiry) and its output 0 pays the treasury at least the price of that
 * script version. The payload text alone proves nothing: anyone can write
 * `kasette:2:MINT:HIRES:<far future>` and send 1 sompi.
 *
 * Script logic mirrors src/lib/kaspa/testnet/covenant.ts and reads the same
 * compiled templates; src/lib/gateway/pass.test.ts checks both agree.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lib", "kaspa", "testnet");
const load = (name) => JSON.parse(readFileSync(join(DIR, name), "utf8"));
/** Script versions, newest first (see covenant.ts). */
export const TEMPLATES = {
  4: load("access-pass-template-v4.json"),
  3: load("access-pass-template-v3.json"),
  2: load("access-pass-template-v2.json"),
  1: load("access-pass-template-v1.json"),
};
export const PASS_VERSIONS = [4, 3, 2, 1];
export const PASS_PERIOD_DAA = TEMPLATES[4].period;
/** Lowest Standard price of any script version: the floor for first-version payments. */
export const MIN_STANDARD_SOMPI = Math.min(...PASS_VERSIONS.map((v) => TEMPLATES[v].prices[0]));
export const TIER_NUM = { STANDARD: 1, LOSSLESS: 2, HIRES: 3 };

const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

function le64(n) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return toHex(b);
}

// ---------- BLAKE2b-256 (RFC 7693); node:crypto only offers the 512-bit digest ----------
const IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const M64 = (1n << 64n) - 1n;
const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & M64;

export function blake2b256(data) {
  const h = [...IV];
  h[0] = h[0] ^ 0x01010000n ^ 32n;
  const blocks = Math.max(1, Math.ceil(data.length / 128));
  for (let i = 0; i < blocks; i++) {
    const block = new Uint8Array(128);
    block.set(data.subarray(i * 128, i * 128 + 128));
    const view = new DataView(block.buffer);
    const m = Array.from({ length: 16 }, (_, j) => view.getBigUint64(j * 8, true));
    const last = i === blocks - 1;
    const t = BigInt(last ? data.length : (i + 1) * 128);
    const v = [...h, ...IV];
    v[12] = (v[12] ^ t) & M64;
    if (last) v[14] = v[14] ^ M64;
    const g = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) & M64;
      v[d] = rotr(v[d] ^ v[a], 32n);
      v[c] = (v[c] + v[d]) & M64;
      v[b] = rotr(v[b] ^ v[c], 24n);
      v[a] = (v[a] + v[b] + y) & M64;
      v[d] = rotr(v[d] ^ v[a], 16n);
      v[c] = (v[c] + v[d]) & M64;
      v[b] = rotr(v[b] ^ v[c], 63n);
    };
    for (let r = 0; r < 12; r++) {
      const s = SIGMA[r % 10];
      g(0, 4, 8, 12, m[s[0]], m[s[1]]);
      g(1, 5, 9, 13, m[s[2]], m[s[3]]);
      g(2, 6, 10, 14, m[s[4]], m[s[5]]);
      g(3, 7, 11, 15, m[s[6]], m[s[7]]);
      g(0, 5, 10, 15, m[s[8]], m[s[9]]);
      g(1, 6, 11, 12, m[s[10]], m[s[11]]);
      g(2, 7, 8, 13, m[s[12]], m[s[13]]);
      g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for (let j = 0; j < 8; j++) h[j] = h[j] ^ v[j] ^ v[j + 8];
  }
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  for (let j = 0; j < 4; j++) view.setBigUint64(j * 8, h[j], true);
  return out;
}

// ---------- Kaspa address → x-only key ----------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values) {
  const GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) if ((c0 >> BigInt(i)) & 1n) c ^= GEN[i];
  }
  return c ^ 1n;
}
function convertBits(data, from, to, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const max = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (pad && bits) out.push((acc << (to - bits)) & max);
  return out;
}

/** x-only public key behind a Schnorr P2PK address (kaspa:q…), or null. */
export function pubkeyOfAddress(address) {
  const [prefix, body] = String(address).toLowerCase().split(":");
  if (!prefix || !body) return null;
  const values = [...body].map((c) => CHARSET.indexOf(c));
  const prefixBits = [...prefix].map((c) => c.charCodeAt(0) & 0x1f);
  if (values.some((v) => v < 0) || polymod([...prefixBits, 0, ...values]) !== 0n) return null;
  const bytes = convertBits(values.slice(0, -8), 5, 8, false);
  return bytes[0] === 0 && bytes.length === 33 ? toHex(Uint8Array.from(bytes.slice(1))) : null;
}

// ---------- the pass ----------
export function redeemScript(treasury, s, version = 4) {
  const t = TEMPLATES[version];
  const state = "20" + s.owner + "08" + le64(s.tier) + "08" + le64(s.expires);
  return t.prefix + state + t.suffix.replace(`20${t.treasuryPlaceholder}`, `20${treasury}`);
}
export const passScriptPublicKey = (redeem) => "aa20" + toHex(blake2b256(fromHex(redeem))) + "87";

/**
 * The script version of a pass transaction, or null when it is not a genuine
 * pass: output 1 must be the covenant for (owner, tier, expires) and output 0
 * must pay `treasuryAddress` at least that version's price for the tier.
 */
export function genuinePass(tx, { owner, treasuryAddress, tier, expires }) {
  const ownerKey = pubkeyOfAddress(owner);
  const treasury = pubkeyOfAddress(treasuryAddress);
  const tierNum = TIER_NUM[tier];
  if (!ownerKey || !treasury || !tierNum) return null;
  const state = { owner: ownerKey, tier: tierNum, expires: Number(expires) };
  const [paid, pass] = [tx.outputs?.[0], tx.outputs?.[1]];
  if (!paid || !pass) return null;
  const version = PASS_VERSIONS.find((v) => pass.script_public_key === passScriptPublicKey(redeemScript(treasury, state, v)));
  if (!version) return null;
  if (paid.script_public_key_address !== treasuryAddress || Number(paid.amount) < TEMPLATES[version].prices[tierNum - 1]) return null;
  return version;
}
