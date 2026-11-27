/**
 * AccessPass covenant (covenants/access_pass.sil) on the browser side: the
 * redeem script of a pass, its P2SH address, and the signature script of a
 * renewal. The script comes from a template compiled by silverc
 * (scripts/build-access-pass.mjs); this file only splices in the treasury key
 * and the state, so no compiler or WASM is needed at runtime.
 */
import templateV4 from "./access-pass-template-v4.json";
import templateV1 from "./access-pass-template-v1.json";
import templateV2 from "./access-pass-template-v2.json";
import templateV3 from "./access-pass-template-v3.json";
import { tr } from "@/lib/i18n";

/**
 * Script versions. 1: first testnet passes, whose close needed a signature
 * Kastle cannot make (no close). 2: close without signature. 3: prices of
 * 2026-11-04 (125 / 175 / 225 KAS). 4: prices of 2026-11-10 (150 / 225 / 300
 * KAS, about 4 € and 8 €). New passes always use the latest version; older
 * passes are still recognised, renewed and closed.
 */
export type PassVersion = 1 | 2 | 3 | 4;
export const PASS_VERSIONS: readonly PassVersion[] = [4, 3, 2, 1];
const TEMPLATES = { 1: templateV1, 2: templateV2, 3: templateV3, 4: templateV4 } as const;

export type PassState = {
  /** x-only public key of the holder (32 bytes, hex). */
  owner: string;
  /** 1 Standard, 2 Lossless, 3 Hi-Res. */
  tier: 1 | 2 | 3;
  /** DAA score at which the pass expires. */
  expires: number;
};

export const PASS_PERIOD_DAA: number = templateV4.period;
export const PASS_PRICES_SOMPI: readonly number[] = templateV4.prices;
/** Prices compiled into a script version: a pass renews into its own version, at its prices. */
export const passPricesOf = (version: PassVersion): readonly number[] => TEMPLATES[version].prices;

// ---------- hex helpers ----------

export const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** 8-byte little-endian, as the covenant stores its int fields. */
function le64(n: number): string {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return toHex(b);
}

/** Canonical push of `hex` (data up to 65535 bytes). */
export function pushData(hex: string): string {
  const n = hex.length / 2;
  if (n <= 75) return n.toString(16).padStart(2, "0") + hex;
  if (n <= 0xff) return "4c" + n.toString(16).padStart(2, "0") + hex;
  return "4d" + toHex(Uint8Array.of(n & 0xff, n >> 8)) + hex;
}

// ---------- BLAKE2b-256 (RFC 7693), for the P2SH script hash ----------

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
const rotr = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & M64;

export function blake2b256(data: Uint8Array): Uint8Array {
  const h = [...IV];
  h[0] = h[0]! ^ 0x01010000n ^ 32n; // no key, 32-byte digest
  const blocks = Math.max(1, Math.ceil(data.length / 128));
  for (let i = 0; i < blocks; i++) {
    const block = new Uint8Array(128);
    block.set(data.subarray(i * 128, i * 128 + 128));
    const view = new DataView(block.buffer);
    const m = Array.from({ length: 16 }, (_, j) => view.getBigUint64(j * 8, true));
    const last = i === blocks - 1;
    const t = BigInt(last ? data.length : (i + 1) * 128);
    const v = [...h, ...IV];
    v[12] = (v[12]! ^ t) & M64;
    if (last) v[14] = v[14]! ^ M64;
    const g = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
      v[a] = (v[a]! + v[b]! + x) & M64;
      v[d] = rotr(v[d]! ^ v[a]!, 32n);
      v[c] = (v[c]! + v[d]!) & M64;
      v[b] = rotr(v[b]! ^ v[c]!, 24n);
      v[a] = (v[a]! + v[b]! + y) & M64;
      v[d] = rotr(v[d]! ^ v[a]!, 16n);
      v[c] = (v[c]! + v[d]!) & M64;
      v[b] = rotr(v[b]! ^ v[c]!, 63n);
    };
    for (let r = 0; r < 12; r++) {
      const s = SIGMA[r % 10]!;
      g(0, 4, 8, 12, m[s[0]!]!, m[s[1]!]!);
      g(1, 5, 9, 13, m[s[2]!]!, m[s[3]!]!);
      g(2, 6, 10, 14, m[s[4]!]!, m[s[5]!]!);
      g(3, 7, 11, 15, m[s[6]!]!, m[s[7]!]!);
      g(0, 5, 10, 15, m[s[8]!]!, m[s[9]!]!);
      g(1, 6, 11, 12, m[s[10]!]!, m[s[11]!]!);
      g(2, 7, 8, 13, m[s[12]!]!, m[s[13]!]!);
      g(3, 4, 9, 14, m[s[14]!]!, m[s[15]!]!);
    }
    for (let j = 0; j < 8; j++) h[j] = h[j]! ^ v[j]! ^ v[j + 8]!;
  }
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  for (let j = 0; j < 4; j++) view.setBigUint64(j * 8, h[j]!, true);
  return out;
}

// ---------- Kaspa addresses (CashAddr-style bech32) ----------

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const VERSION_PUBKEY = 0;
const VERSION_SCRIPT_HASH = 8;

function polymod(values: number[]): bigint {
  const GEN = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i++) if ((c0 >> BigInt(i)) & 1n) c ^= GEN[i]!;
  }
  return c ^ 1n;
}

function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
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

const prefixBits = (prefix: string) => [...prefix].map((c) => c.charCodeAt(0) & 0x1f);

export function encodeAddress(prefix: string, version: number, payload: Uint8Array): string {
  const data = convertBits([version, ...payload], 8, 5, true);
  const checksum = polymod([...prefixBits(prefix), 0, ...data, 0, 0, 0, 0, 0, 0, 0, 0]);
  const check = Array.from({ length: 8 }, (_, i) => Number((checksum >> BigInt(5 * (7 - i))) & 31n));
  return `${prefix}:${[...data, ...check].map((d) => CHARSET[d]).join("")}`;
}

export function decodeAddress(address: string): { prefix: string; version: number; payload: Uint8Array } {
  const [prefix, body] = address.toLowerCase().split(":");
  if (!prefix || !body) throw new Error(tr("err.invalidKaspaAddress"));
  const values = [...body].map((c) => CHARSET.indexOf(c));
  if (values.some((v) => v < 0) || polymod([...prefixBits(prefix), 0, ...values]) !== 0n) {
    throw new Error(tr("err.invalidKaspaAddress"));
  }
  const bytes = convertBits(values.slice(0, -8), 5, 8, false);
  return { prefix, version: bytes[0]!, payload: Uint8Array.from(bytes.slice(1)) };
}

/** x-only public key behind a Schnorr P2PK address (kaspatest:q…). */
export function pubkeyOfAddress(address: string): string {
  const { version, payload } = decodeAddress(address);
  if (version !== VERSION_PUBKEY || payload.length !== 32) throw new Error(tr("err.aSchnorrAddressQ"));
  return toHex(payload);
}

// ---------- the pass ----------

export function encodeState(s: PassState): string {
  return "20" + s.owner + "08" + le64(s.tier) + "08" + le64(s.expires);
}

/** Redeem script of a pass paying `treasury` (x-only key hex) in state `s`. */
export function redeemScript(treasury: string, s: PassState, version: PassVersion = 4): string {
  const t = TEMPLATES[version];
  return t.prefix + encodeState(s) + t.suffix.replace(`20${t.treasuryPlaceholder}`, `20${treasury}`);
}

/** scriptPublicKey of the P2SH output holding the pass: OP_BLAKE2B <hash> OP_EQUAL. */
export function passScriptPublicKey(redeem: string): string {
  return "aa20" + toHex(blake2b256(fromHex(redeem))) + "87";
}

export function passAddress(prefix: string, redeem: string): string {
  return encodeAddress(prefix, VERSION_SCRIPT_HASH, blake2b256(fromHex(redeem)));
}

/** Most of the deposit a close may spend on fees (MAX_CLOSE_FEE in the covenant). */
export const MAX_CLOSE_FEE = 1_000_000;

/** Signature script spending an expired pass (version 2) through `close()`. */
export function closeSignatureScript(redeem: string): string {
  return pushData(templateV4.dispatch.close) + pushData(redeem);
}

/** Signature script spending the pass through `renew(newTier)` (same entry in every version). */
export function renewSignatureScript(redeem: string, newTier: PassState["tier"]): string {
  return (0x50 + newTier).toString(16) + pushData(templateV4.dispatch.renew) + pushData(redeem);
}

/** Expiry after a renewal at DAA score `now` (lock time of the transaction). */
export const renewedExpiry = (s: PassState, now: number) => Math.max(now, s.expires) + PASS_PERIOD_DAA;
