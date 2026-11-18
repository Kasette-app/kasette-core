import { Mp3Encoder } from "@breezystack/lamejs";
import { describe, expect, it } from "vitest";
import { decryptAudio, encryptAudio, newTrackKey } from "./encryption";
import { copyKey } from "./copies";

describe("quality copies", () => {
  it("derives a stable key, different from the master's", async () => {
    const master = newTrackKey();
    const a = await copyKey(master, "standard");
    expect(a).toBe(await copyKey(master, "standard"));
    expect(a).not.toBe(master);
    expect(a).not.toBe(await copyKey(master, "hifi"));
    expect(a).not.toBe(await copyKey(newTrackKey(), "standard"));
  });

  it("decrypts only with the derived key", async () => {
    const master = newTrackKey();
    const data = new TextEncoder().encode("mp3 frames").buffer as ArrayBuffer;
    const sealed = (await encryptAudio(data, await copyKey(master, "standard"))) as Uint8Array<ArrayBuffer>;
    expect(new TextDecoder().decode(await decryptAudio(sealed, await copyKey(master, "standard")))).toBe("mp3 frames");
    await expect(decryptAudio(sealed, master)).rejects.toThrow();
  });

  it("encodes MP3 frames at 320 kbps", () => {
    const tone = Int16Array.from({ length: 44_100 }, (_, i) => Math.round(Math.sin(i / 10) * 10_000));
    const enc = new Mp3Encoder(2, 44_100, 320);
    // The encoder hands back signed bytes; a Uint8Array reads them as stored in the file.
    const out = new Uint8Array([...enc.encodeBuffer(tone, tone), ...enc.flush()]);
    // Frame sync, MPEG-1 Layer III, bitrate index 14 (320 kbps).
    expect(out[0]).toBe(0xff);
    expect(out[1]! & 0xe0).toBe(0xe0);
    expect(out[2]! >> 4).toBe(14);
    // About one second at 320 kbps: ~40 KB.
    expect(out.length).toBeGreaterThan(35_000);
  });
});
