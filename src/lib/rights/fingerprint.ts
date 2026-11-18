/**
 * Audio fingerprints (roadmap, phase 12): Chromaprint, the algorithm behind
 * AcoustID, computed in the browser. Two encodings of the same recording
 * give fingerprints whose 32-bit items mostly agree once aligned; unrelated
 * recordings agree on about half the bits.
 *
 * This file is pure (comparison); lib/rights/fingerprintAudio.ts runs the
 * WebAssembly module on audio files.
 */

/** Share of matching bits at or above which two recordings are the same. */
export const SAME_RECORDING = 0.85;
/** Items compared at least (about 4 s of audio, one item per ~0.12 s). */
const MIN_OVERLAP = 32;

const popcount = (x: number) => {
  let v = x >>> 0;
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/**
 * Best share of matching bits between two raw fingerprints, trying every
 * shift that keeps enough overlap (so a re-upload cut or padded at the start
 * still matches). 0 when they are too short to compare.
 */
export function similarity(a: readonly number[], b: readonly number[], maxShift = 120): number {
  let best = 0;
  for (let shift = -maxShift; shift <= maxShift; shift++) {
    const start = Math.max(0, -shift);
    const end = Math.min(a.length, b.length - shift);
    const n = end - start;
    if (n < MIN_OVERLAP) continue;
    let diff = 0;
    for (let i = start; i < end; i++) diff += popcount(a[i]! ^ b[i + shift]!);
    best = Math.max(best, 1 - diff / (n * 32));
  }
  return best;
}

export type FingerprintMatch = { trackId: string; score: number };

/** Catalogue tracks the upload matches, best first. */
export function matches(upload: readonly number[], catalogue: { trackId: string; fp: readonly number[] }[]): FingerprintMatch[] {
  return catalogue
    .map((c) => ({ trackId: c.trackId, score: similarity(upload, c.fp) }))
    .filter((m) => m.score >= SAME_RECORDING)
    .sort((x, y) => y.score - x.score);
}
