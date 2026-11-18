/**
 * Lighter copies of a master, made in the artist's browser at publish time so
 * every subscriber streams the quality they pay for:
 *
 *   master Hi-Res  → Hi-Fi copy (FLAC 16-bit / 44.1 kHz) + Standard copy (MP3 320)
 *   master Hi-Fi   → Standard copy (MP3 320)
 *   master Standard → nothing
 *
 * Each copy is encrypted like the master, with its own key derived from the
 * master's (HKDF): an encrypted file's nonces come from chunk indexes, so two
 * files must never share a key. Nothing else to store or deposit.
 */
import { Mp3Encoder } from "@breezystack/lamejs";
import { encodeFlac16 } from "./flac";

export type Copy = "standard" | "hifi";

const RATE = 44_100;
const KBPS = 320;
/** Samples per encodeBuffer call (a multiple of the MP3 frame, 1152). */
const BLOCK = 1152 * 20;

/** Encodes `file` as MP3 320 kbps at 44.1 kHz, stereo (mono stays mono). */
export async function encodeStandard(file: Blob, onProgress?: (done: number) => void): Promise<Uint8Array> {
  const { audio, channels, pcm } = await decode16(file);
  const encoder = new Mp3Encoder(channels, RATE, KBPS);
  const parts: Uint8Array[] = [];
  for (let at = 0; at < audio.length; at += BLOCK) {
    const [l, r] = pcm.map((p) => p.subarray(at, at + BLOCK));
    parts.push(encoder.encodeBuffer(l!, r));
    // Give the page a breath now and then so the studio stays responsive.
    if ((at / BLOCK) % 25 === 24) {
      onProgress?.(at / audio.length);
      await new Promise((r) => setTimeout(r));
    }
  }
  parts.push(encoder.flush());
  onProgress?.(1);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Encodes `file` as FLAC 16-bit at 44.1 kHz: the Hi-Fi (CD quality) copy of a Hi-Res master. */
export async function encodeHifi(file: Blob, onProgress?: (done: number) => void): Promise<Uint8Array> {
  return encodeFlac16((await decode16(file)).pcm, RATE, onProgress);
}

/** Decodes `file` to 16-bit PCM at 44.1 kHz (an offline context resamples Hi-Res masters). */
async function decode16(file: Blob) {
  const audio = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await file.arrayBuffer());
  const channels = Math.min(2, audio.numberOfChannels);
  return { audio, channels, pcm: Array.from({ length: channels }, (_, c) => toInt16(audio.getChannelData(c))) };
}

function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** A copy's key, derived from the master's key (base64 in, base64 out). */
export async function copyKey(masterKey: string, copy: Copy): Promise<string> {
  const k = await crypto.subtle.importKey("raw", unb64(masterKey), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(`kasette:${copy}:1`) },
    k,
    256,
  );
  return b64(new Uint8Array(bits));
}
