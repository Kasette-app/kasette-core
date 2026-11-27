/**
 * Runs Chromaprint (WebAssembly, @unimusic/chromaprint, MIT) on audio in the
 * browser and returns the raw fingerprint (32-bit items). The .wasm file is
 * served from public/vendor, so it is loaded with an explicit path.
 *
 * Catalogue fingerprints are computed on demand from each track's public
 * audio and kept in localStorage: nothing is sent anywhere.
 */
import { tracks as catalogTracks, communityTracks } from "@/lib/api/catalogIndex";
import { ipfsUrls } from "@/lib/audio/source";
import { type FingerprintMatch, matches } from "./fingerprint";
import { tr } from "@/lib/i18n";

/** Seconds of audio fingerprinted (from the start). */
const SECONDS = 90;
const CACHE = "kasette.fp.v1.";

type ChromaprintModule = {
  HEAP16: Int16Array;
  HEAP32: Int32Array;
  _malloc(n: number): number;
  _free(p: number): void;
  _chromaprint_new(algorithm: number): number;
  _chromaprint_start(ctx: number, rate: number, channels: number): number;
  _chromaprint_feed(ctx: number, ptr: number, n: number): number;
  _chromaprint_finish(ctx: number): number;
  _chromaprint_get_raw_fingerprint(ctx: number, fpPtr: number, sizePtr: number): number;
  _chromaprint_free(ctx: number): void;
};

let modulePromise: Promise<ChromaprintModule> | null = null;
function chromaprint(): Promise<ChromaprintModule> {
  modulePromise ??= import("@unimusic/chromaprint/dist/chromaprint.js").then(
    (m) => (m.default as (o: object) => Promise<ChromaprintModule>)({ locateFile: () => "/vendor/chromaprint.wasm" }),
  );
  return modulePromise;
}

/** Raw Chromaprint fingerprint of an encoded audio file (mp3, flac, wav…). */
export async function fingerprintAudio(data: ArrayBuffer): Promise<number[]> {
  const ctx = new AudioContext();
  let audio: AudioBuffer;
  try {
    audio = await ctx.decodeAudioData(data);
  } finally {
    void ctx.close();
  }
  // Mono, 16-bit, first SECONDS seconds.
  const n = Math.min(audio.length, SECONDS * audio.sampleRate);
  const pcm = new Int16Array(n);
  const chans = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const ch of chans) s += ch[i]!;
    pcm[i] = Math.max(-1, Math.min(1, s / chans.length)) * 32767;
  }
  const M = await chromaprint();
  const cp = M._chromaprint_new(1);
  const buf = M._malloc(pcm.length * 2);
  const fpPtr = M._malloc(4);
  const sizePtr = M._malloc(4);
  try {
    M.HEAP16.set(pcm, buf / 2);
    if (!M._chromaprint_start(cp, audio.sampleRate, 1) || !M._chromaprint_feed(cp, buf, pcm.length) || !M._chromaprint_finish(cp)) {
      throw new Error(tr("audio.fingerprintFailed"));
    }
    if (!M._chromaprint_get_raw_fingerprint(cp, fpPtr, sizePtr)) throw new Error(tr("audio.fingerprintFailed"));
    const size = M.HEAP32[sizePtr / 4]!;
    const items = M.HEAP32[fpPtr / 4]!;
    const out = Array.from(M.HEAP32.subarray(items / 4, items / 4 + size));
    M._free(items);
    return out;
  } finally {
    M._free(buf);
    M._free(fpPtr);
    M._free(sizePtr);
    M._chromaprint_free(cp);
  }
}

/** A catalogue track's public audio URL, if it has one (synthesized tracks have none). */
function audioUrl(src: string | undefined): string | null {
  if (!src) return null;
  if (src.startsWith("ipfs://")) return ipfsUrls(src)[0] ?? null;
  return src;
}

async function catalogueFingerprint(trackId: string, src: string): Promise<number[] | null> {
  try {
    const hit = localStorage.getItem(CACHE + trackId);
    if (hit) return JSON.parse(hit) as number[];
  } catch {}
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const fp = await fingerprintAudio(await res.arrayBuffer());
    try {
      localStorage.setItem(CACHE + trackId, JSON.stringify(fp));
    } catch {}
    return fp;
  } catch {
    return null;
  }
}

/**
 * Catalogue tracks (free catalogue and shared releases) that sound like
 * `file`, best first. `skip` leaves out tracks the uploader owns.
 */
export async function findCopies(file: Blob, skip: (trackId: string) => boolean = () => false): Promise<FingerprintMatch[]> {
  const upload = await fingerprintAudio(await file.arrayBuffer());
  const candidates = [...catalogTracks, ...communityTracks()].filter((t) => !skip(t.id));
  const catalogue: { trackId: string; fp: number[] }[] = [];
  for (const t of candidates) {
    const url = audioUrl(t.audioSrc);
    if (!url) continue;
    const fp = await catalogueFingerprint(t.id, url);
    if (fp) catalogue.push({ trackId: t.id, fp });
  }
  return matches(upload, catalogue);
}
