import { tr } from "@/lib/i18n";
/**
 * Audio files encrypted before they leave the artist's browser (roadmap,
 * phase 8): whatever host keeps a copy (Sia, IPFS, a cache), it is noise
 * without the track's key. Destroying the key erases the track for good,
 * copies included ("crypto-shredding").
 *
 * Format, chunked so a player can seek without decrypting the whole file:
 *
 *   "KSTE" | version (1 byte) | chunk size (4 bytes, big-endian) | original size (8 bytes)
 *   then, per chunk: AES-256-GCM(chunk) = ciphertext + 16-byte tag
 *
 * Each chunk's nonce is derived from its index (never reused: one key per
 * file), so any chunk decrypts on its own.
 */

const MAGIC = [0x4b, 0x53, 0x54, 0x45]; // "KSTE"
const VERSION = 1;
const HEADER = 4 + 1 + 4 + 8;
const TAG = 16;
/** 256 KiB of audio per chunk: a few seconds of FLAC, a seek costs one chunk. */
export const CHUNK_SIZE = 256 * 1024;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** A new random key for one track, base64. */
export function newTrackKey(): string {
  return b64(crypto.getRandomValues(new Uint8Array(32)));
}

const importKey = (key: string) => crypto.subtle.importKey("raw", unb64(key), "AES-GCM", false, ["encrypt", "decrypt"]);

function nonce(index: number): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(index));
  return iv;
}

/** Encrypts a whole file with `key`, chunk by chunk. */
export async function encryptAudio(data: ArrayBuffer, key: string, chunkSize = CHUNK_SIZE): Promise<Uint8Array> {
  const k = await importKey(key);
  const src = new Uint8Array(data);
  const chunks = Math.max(1, Math.ceil(src.length / chunkSize));
  const out = new Uint8Array(HEADER + src.length + chunks * TAG);
  out.set(MAGIC, 0);
  out[4] = VERSION;
  const view = new DataView(out.buffer);
  view.setUint32(5, chunkSize);
  view.setBigUint64(9, BigInt(src.length));
  let at = HEADER;
  for (let i = 0; i < chunks; i++) {
    const plain = src.subarray(i * chunkSize, Math.min(src.length, (i + 1) * chunkSize));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(i) }, k, plain));
    out.set(sealed, at);
    at += sealed.length;
  }
  return out;
}

/** The 17-byte header an encrypted file starts with (same layout as encryptAudio). */
export function headerFor(chunkSize: number, size: number): Uint8Array {
  const head = new Uint8Array(HEADER);
  head.set(MAGIC, 0);
  head[4] = VERSION;
  const view = new DataView(head.buffer);
  view.setUint32(5, chunkSize);
  view.setBigUint64(9, BigInt(size));
  return head;
}

/** Encrypts one chunk with a file key (its nonce comes from the chunk index). */
export async function encryptChunk(key: string, index: number, plain: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(index) }, await importKey(key), plain));
}

/**
 * Another key for another file of the same release (the video, say). AES-GCM
 * must never seal two different files with the same key and nonce, and chunk
 * nonces restart at 0 for every file: the video therefore gets its own key,
 * derived from the episode's, which the nodes only ever see once.
 */
export async function deriveSubkey(base: string, context: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", unb64(base), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(context) },
    material,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  return b64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

export type EncryptedHeader = { chunkSize: number; size: number; chunks: number };

export function readHeader(head: Uint8Array): EncryptedHeader {
  if (head.length < HEADER || MAGIC.some((m, i) => head[i] !== m) || head[4] !== VERSION) throw new Error(tr("err.invalidEncryptedAudioFile"));
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const chunkSize = view.getUint32(5);
  const size = Number(view.getBigUint64(9));
  return { chunkSize, size, chunks: Math.max(1, Math.ceil(size / chunkSize)) };
}

/** Where chunk `index` lies in the encrypted file (for an HTTP Range request). */
export function chunkRange(h: EncryptedHeader, index: number): { start: number; end: number } {
  const start = HEADER + index * (h.chunkSize + TAG);
  const plain = Math.min(h.chunkSize, h.size - index * h.chunkSize);
  return { start, end: start + plain + TAG };
}

/** The chunk holding byte `offset` of the original audio (to seek). */
export const chunkOf = (h: EncryptedHeader, offset: number) => Math.min(h.chunks - 1, Math.floor(offset / h.chunkSize));

/** Decrypts one chunk; throws if the key is wrong or the data was altered. */
export async function decryptChunk(key: string, index: number, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(index) }, await importKey(key), sealed));
}

/** Decrypts a whole encrypted file. */
export async function decryptAudio(data: Uint8Array<ArrayBuffer>, key: string): Promise<Uint8Array> {
  const h = readHeader(data.subarray(0, HEADER));
  const out = new Uint8Array(h.size);
  for (let i = 0; i < h.chunks; i++) {
    const { start, end } = chunkRange(h, i);
    out.set(await decryptChunk(key, i, data.slice(start, end)), i * h.chunkSize);
  }
  return out;
}
