import { tr } from "@/lib/i18n";
/**
 * A small 16-bit FLAC encoder, for the Hi-Fi copy (CD quality) of Hi-Res
 * masters. Lossless: a decoder gets the exact samples back.
 *
 * It keeps to the simple parts of the format: blocks of 4096 samples, each
 * channel coded on its own with the best fixed predictor (orders 0 to 4) and
 * Rice-coded residuals. Files come out a little bigger than the reference
 * encoder's (no LPC), well below WAV.
 */

const BLOCK = 4096;
const MAX_PARTITION_ORDER = 6;

class Bits {
  private buf = new Uint8Array(1 << 16);
  private len = 0;
  private acc = 0;
  private n = 0;

  /** Writes the `count` low bits of `value` (count ≤ 24). */
  write(value: number, count: number) {
    for (let i = count - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >>> i) & 1);
      if (++this.n === 8) this.flushByte();
    }
  }

  writeSigned(value: number, count: number) {
    this.write(value & ((1 << count) - 1), count);
  }

  /** `q` zeros then a one. */
  unary(q: number) {
    for (let i = 0; i < q; i++) {
      this.acc <<= 1;
      if (++this.n === 8) this.flushByte();
    }
    this.write(1, 1);
  }

  alignByte() {
    if (this.n) this.write(0, 8 - this.n);
  }

  bytes(from = 0) {
    return this.buf.subarray(from, this.len);
  }

  get length() {
    return this.len;
  }

  private flushByte() {
    if (this.len === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = this.acc & 0xff;
    this.acc = 0;
    this.n = 0;
  }
}

const CRC8 = Uint8Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  return c;
});
const CRC16 = Uint16Array.from({ length: 256 }, (_, i) => {
  let c = i << 8;
  for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
  return c;
});
const crc8 = (b: Uint8Array) => b.reduce((c, x) => CRC8[c ^ x]!, 0);
const crc16 = (b: Uint8Array) => b.reduce((c, x) => ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ x]!, 0);

/** Residuals of the fixed predictor of `order` (the first `order` samples are warm-up). */
function residuals(x: Int32Array, order: number): Int32Array {
  const r = new Int32Array(x.length - order);
  for (let i = order; i < x.length; i++) {
    const a = x[i - 1]!, b = x[i - 2]!, c = x[i - 3]!, d = x[i - 4]!;
    const p = order === 0 ? 0 : order === 1 ? a : order === 2 ? 2 * a - b : order === 3 ? 3 * a - 3 * b + c : 4 * a - 6 * b + 4 * c - d;
    r[i - order] = x[i]! - p;
  }
  return r;
}

const zigzag = (v: number) => (v >= 0 ? 2 * v : -2 * v - 1);

/** Best Rice parameter for residuals [from, to) and its cost in bits. */
function rice(r: Int32Array, from: number, to: number): { k: number; bits: number } {
  let sum = 0;
  for (let i = from; i < to; i++) sum += zigzag(r[i]!);
  const n = to - from;
  let best = { k: 0, bits: Infinity };
  for (let k = 0; k <= 14; k++) {
    // Close estimate: the quotients add up to about sum >> k.
    const bits = 4 + n * (k + 1) + Math.floor(sum / 2 ** k);
    if (bits < best.bits) best = { k, bits };
  }
  return best;
}

type Plan = { order: number; r: Int32Array; partitionOrder: number; ks: number[]; bits: number };

function planFixed(x: Int32Array, order: number): Plan {
  const r = residuals(x, order);
  let best: Plan = { order, r, partitionOrder: 0, ks: [], bits: Infinity };
  for (let p = 0; p <= MAX_PARTITION_ORDER; p++) {
    const parts = 1 << p;
    if (x.length % parts || x.length / parts <= order) break;
    const size = x.length / parts;
    const ks: number[] = [];
    let bits = 16 * order + 6;
    for (let i = 0; i < parts; i++) {
      const from = i === 0 ? 0 : i * size - order;
      const to = (i + 1) * size - order;
      const k = rice(r, from, to);
      ks.push(k.k);
      bits += k.bits;
    }
    if (bits < best.bits) best = { order, r, partitionOrder: p, ks, bits };
  }
  return best;
}

function writeSubframe(out: Bits, x: Int32Array) {
  if (x.every((v) => v === x[0])) {
    out.write(0b00000000, 8); // pad, CONSTANT, no wasted bits
    out.writeSigned(x[0]!, 16);
    return;
  }
  let best: Plan | null = null;
  for (let order = 0; order <= Math.min(4, x.length - 1); order++) {
    const plan = planFixed(x, order);
    if (!best || plan.bits < best.bits) best = plan;
  }
  if (!best || best.bits >= 16 * x.length) {
    out.write(0b00000010, 8); // VERBATIM
    for (const v of x) out.writeSigned(v, 16);
    return;
  }
  out.write((0b001000 | best.order) << 1, 8); // FIXED of this order
  for (let i = 0; i < best.order; i++) out.writeSigned(x[i]!, 16);
  out.write(0, 2); // Rice, 4-bit parameters
  out.write(best.partitionOrder, 4);
  const parts = 1 << best.partitionOrder;
  const size = x.length / parts;
  for (let i = 0; i < parts; i++) {
    const k = best.ks[i]!;
    out.write(k, 4);
    const from = i === 0 ? 0 : i * size - best.order;
    const to = (i + 1) * size - best.order;
    for (let j = from; j < to; j++) {
      const u = zigzag(best.r[j]!);
      out.unary(Math.floor(u / 2 ** k));
      if (k) out.write(u & ((1 << k) - 1), k);
    }
  }
}

/** Frame number as FLAC's UTF-8-like code (1 to 6 bytes). */
function utf8(n: number): number[] {
  if (n < 0x80) return [n];
  const tail: number[] = [];
  // Each extra byte carries 6 bits; the lead byte has room for 6 - extra bits.
  for (let extra = 1; extra <= 5; extra++) {
    tail.unshift(0x80 | (n & 0x3f));
    n = Math.floor(n / 64);
    if (n < 1 << (6 - extra)) return [((0xff00 >> (extra + 1)) & 0xff) | n, ...tail];
  }
  throw new Error(tr("err.tooManyFlacFrames"));
}

const RATE_CODES: Record<number, number> = { 88200: 0b0001, 44100: 0b1001, 48000: 0b1010, 96000: 0b1011 };

/** Encodes 16-bit PCM (one Int16Array per channel, 1 or 2 channels) as FLAC. */
export async function encodeFlac16(pcm: Int16Array[], sampleRate: number, onProgress?: (done: number) => void): Promise<Uint8Array> {
  const channels = pcm.length;
  const total = pcm[0]!.length;
  const out = new Bits();
  for (const c of "fLaC") out.write(c.charCodeAt(0), 8);
  // STREAMINFO (last metadata block).
  out.write(0x80, 8);
  out.write(34, 24);
  out.write(BLOCK, 16);
  out.write(BLOCK, 16);
  out.write(0, 24); // min/max frame size unknown
  out.write(0, 24);
  out.write(sampleRate >>> 4, 16);
  out.write(sampleRate & 0xf, 4);
  out.write(channels - 1, 3);
  out.write(15, 5); // 16 bits per sample
  out.write(Math.floor(total / 2 ** 32), 4);
  out.write(Math.floor(total / 2 ** 16) & 0xffff, 16);
  out.write(total & 0xffff, 16);
  for (let i = 0; i < 16; i++) out.write(0, 8); // MD5 unknown

  for (let frame = 0, at = 0; at < total; frame++, at += BLOCK) {
    const size = Math.min(BLOCK, total - at);
    const start = out.length;
    out.write(0xfff8, 16); // sync, fixed block size
    out.write(size === BLOCK ? 0b1100 : 0b0111, 4);
    out.write(RATE_CODES[sampleRate] ?? 0, 4);
    out.write(channels - 1, 4); // independent channels
    out.write(0b100, 3); // 16 bits
    out.write(0, 1);
    for (const b of utf8(frame)) out.write(b, 8);
    if (size !== BLOCK) out.write(size - 1, 16);
    out.write(crc8(out.bytes(start)), 8);
    for (const ch of pcm) writeSubframe(out, Int32Array.from(ch.subarray(at, at + size)));
    out.alignByte();
    out.write(crc16(out.bytes(start)), 16);
    // Give the page a breath now and then.
    if (frame % 64 === 63) {
      onProgress?.(at / total);
      await new Promise((r) => setTimeout(r));
    }
  }
  onProgress?.(1);
  return out.bytes().slice();
}
