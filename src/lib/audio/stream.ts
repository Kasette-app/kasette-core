/**
 * Streaming an encrypted file (podcasts, phase 2): instead of downloading the
 * whole file and decrypting it in memory, the page hands the key and the
 * encrypted URL to the service worker, which answers `Range` requests on a
 * virtual URL, decrypting only the chunks the player asks for. Audio and video
 * both work, because the browser's own media stack sees a normal HTTP file.
 *
 * The service worker (public/sw.js) repeats the chunk arithmetic below in
 * plain JavaScript; keep the two in sync (tests cover this module).
 */
import { type EncryptedHeader, decryptChunk, readHeader } from "./encryption";
import { tr } from "@/lib/i18n";

export const STREAM_PREFIX = "/__kasette/stream/";
export const HEADER_BYTES = 17;
export const TAG_BYTES = 16;

export const streamUrl = (id: string) => `${STREAM_PREFIX}${encodeURIComponent(id)}`;

export type StreamMeta = {
  /** Where the encrypted file really is (a node). */
  url: string;
  /** Base64 AES-GCM key of the master (or of the copy). */
  key: string;
  mime: string;
  header: EncryptedHeader;
};

/** Reads the 17-byte header of an encrypted file with one small range request. */
export async function encryptedMeta(url: string): Promise<EncryptedHeader> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${HEADER_BYTES - 1}` } });
  if (!res.ok) throw new Error(tr("err.encryptedFileUnreachable", { a: res.status }));
  const head = new Uint8Array(await res.arrayBuffer());
  return readHeader(head);
}

/** The chunks that hold the plaintext bytes `start..end` (inclusive). */
export function chunksFor(header: EncryptedHeader, start: number, end: number): number[] {
  const first = Math.max(0, Math.floor(start / header.chunkSize));
  const last = Math.min(header.chunks - 1, Math.floor(end / header.chunkSize));
  const out: number[] = [];
  for (let i = first; i <= last; i++) out.push(i);
  return out;
}

/** Where chunk `index` lies in the encrypted file, as an inclusive HTTP range. */
export function chunkBytes(header: EncryptedHeader, index: number): { start: number; end: number } {
  const start = HEADER_BYTES + index * (header.chunkSize + TAG_BYTES);
  const plain = Math.min(header.chunkSize, header.size - index * header.chunkSize);
  return { start, end: start + plain + TAG_BYTES - 1 };
}

/** Parses a `Range: bytes=a-b` header against a plaintext size; null when absent. */
export function parseRange(value: string | null, size: number): { start: number; end: number } | null {
  const m = value ? /^bytes=(\d*)-(\d*)$/.exec(value.trim()) : null;
  if (!m) return null;
  let start: number;
  let end: number;
  if (!m[1] && m[2]) {
    // Suffix range: the last N bytes.
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = m[1] ? Number(m[1]) : 0;
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

/** Fetches and decrypts the chunks covering a plaintext range (used by tests, and as a fallback). */
export async function decryptRange(meta: StreamMeta, start: number, end: number): Promise<Uint8Array> {
  const { header } = meta;
  const indices = chunksFor(header, start, end);
  const parts: Uint8Array[] = [];
  for (const i of indices) {
    const { start: from, end: to } = chunkBytes(header, i);
    const res = await fetch(meta.url, { headers: { Range: `bytes=${from}-${to}` } });
    if (res.status !== 206) throw new Error(tr("err.theNodeDidnT", { a: res.status }));
    parts.push(await decryptChunk(meta.key, i, new Uint8Array(await res.arrayBuffer())));
  }
  const plain = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    plain.set(p, at);
    at += p.byteLength;
  }
  const first = indices[0]!;
  const offset = start - first * header.chunkSize;
  return plain.slice(offset, offset + (end - start + 1));
}

/** True when the page is controlled by the service worker (it can answer for us). */
export function streamingReady(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && Boolean(navigator.serviceWorker.controller);
}

/** Hands a file and its key to the service worker, under its virtual URL. */
export function registerStream(id: string, meta: StreamMeta): void {
  navigator.serviceWorker.controller?.postMessage({ type: "kasette:stream", id, ...meta });
}

export function unregisterStream(id: string): void {
  navigator.serviceWorker.controller?.postMessage({ type: "kasette:stream-drop", id });
}

/**
 * Registers a stream and waits until the worker has it (it answers `ready`):
 * the player must not ask for the URL before the key is there.
 */
export function prepareStream(id: string, meta: StreamMeta): Promise<void> {
  const worker = navigator.serviceWorker.controller;
  if (!worker) return Promise.reject(new Error(tr("err.serviceWorkerUnavailable")));
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(tr("err.theServiceWorkerDidn"))), 4000);
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "kasette:stream-ready" && event.data.id === id) {
        window.clearTimeout(timer);
        navigator.serviceWorker.removeEventListener("message", onMessage);
        resolve();
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    worker.postMessage({ type: "kasette:stream", id, ...meta });
  });
}
