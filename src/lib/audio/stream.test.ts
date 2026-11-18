import { describe, expect, it } from "vitest";
import { encryptAudio, newTrackKey } from "./encryption";
import { chunkBytes, chunksFor, decryptRange, parseRange, type StreamMeta } from "./stream";

const CHUNK = 64;
const size = 200;
const plain = Uint8Array.from({ length: size }, (_, i) => i % 251);

async function build() {
  const key = newTrackKey();
  const encrypted = await encryptAudio(plain.buffer.slice(0) as ArrayBuffer, key, CHUNK);
  const header = { chunkSize: CHUNK, size, chunks: Math.ceil(size / CHUNK) };
  return { encrypted, key, header };
}

describe("encrypted streaming", () => {
  it("maps a byte range to the chunks holding it", async () => {
    const { header } = await build();
    expect(chunksFor(header, 0, 10)).toEqual([0]);
    expect(chunksFor(header, 60, 70)).toEqual([0, 1]);
    expect(chunksFor(header, 130, 199)).toEqual([2, 3]);
  });

  it("gives the encrypted byte range of a chunk", async () => {
    const { header } = await build();
    expect(chunkBytes(header, 0)).toEqual({ start: 17, end: 17 + 64 + 16 - 1 });
    expect(chunkBytes(header, 3)).toEqual({ start: 17 + 3 * 80, end: 17 + 3 * 80 + (200 - 192) + 16 - 1 });
  });

  it("parses Range headers", () => {
    expect(parseRange("bytes=10-20", 100)).toEqual({ start: 10, end: 20 });
    expect(parseRange("bytes=10-", 100)).toEqual({ start: 10, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=0-999", 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange(null, 100)).toBeNull();
  });

  it("decrypts only the requested range", async () => {
    const { encrypted, key, header } = await build();
    const meta: StreamMeta = { url: "memory://file", key, mime: "audio/mpeg", header };
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const m = /^bytes=(\d+)-(\d+)$/.exec(String((init?.headers as Record<string, string>)?.Range ?? ""));
      if (!m) return new Response("", { status: 400 });
      return new Response(encrypted.slice(Number(m[1]), Number(m[2]) + 1), { status: 206 });
    }) as typeof fetch;
    try {
      const got = await decryptRange(meta, 60, 130);
      expect([...got]).toEqual([...plain.slice(60, 131)]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
