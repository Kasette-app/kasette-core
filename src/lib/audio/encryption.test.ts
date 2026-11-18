import { describe, expect, it } from "vitest";
import { chunkOf, chunkRange, decryptAudio, decryptChunk, encryptAudio, newTrackKey, readHeader } from "./encryption";

const audio = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256);

describe("audio encryption", () => {
  it("round-trips a file, and the ciphertext hides it", async () => {
    const key = newTrackKey();
    const src = audio(10_000);
    const enc = await encryptAudio(src.buffer, key, 4096);
    expect(enc.length).toBe(17 + 10_000 + 3 * 16);
    expect(Buffer.from(enc).includes(Buffer.from(src.subarray(100, 200)))).toBe(false);
    expect(await decryptAudio(new Uint8Array(enc), key)).toEqual(src);
  });

  it("decrypts one chunk alone, to seek", async () => {
    const key = newTrackKey();
    const src = audio(10_000);
    const enc = await encryptAudio(src.buffer, key, 4096);
    const h = readHeader(enc.subarray(0, 17));
    const i = chunkOf(h, 9_000);
    expect(i).toBe(2);
    const { start, end } = chunkRange(h, i);
    expect(await decryptChunk(key, i, enc.slice(start, end))).toEqual(src.subarray(8192));
  });

  it("is unreadable once the key is gone, or with another key", async () => {
    const enc = await encryptAudio(audio(5_000).buffer, newTrackKey(), 4096);
    await expect(decryptAudio(new Uint8Array(enc), newTrackKey())).rejects.toThrow();
  });

  it("rejects an altered file", async () => {
    const key = newTrackKey();
    const enc = new Uint8Array(await encryptAudio(audio(5_000).buffer, key, 4096));
    enc[40]! ^= 1;
    await expect(decryptAudio(enc, key)).rejects.toThrow();
  });
});
