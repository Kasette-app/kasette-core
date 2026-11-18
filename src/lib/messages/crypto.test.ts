import { describe, expect, it } from "vitest";
import { createMessageKeys, open, seal } from "./crypto";

describe("message encryption", () => {
  it("both sides read the conversation, nobody else", async () => {
    const [ana, bob, eve] = await Promise.all([createMessageKeys(), createMessageKeys(), createMessageKeys()]);
    const sealed = await seal(ana.priv, bob.pub, "Salut, j'adore ton dernier EP 🎧");
    expect(await open(bob.priv, ana.pub, sealed)).toBe("Salut, j'adore ton dernier EP 🎧");
    expect(await open(ana.priv, bob.pub, sealed)).toBe("Salut, j'adore ton dernier EP 🎧");
    expect(await open(eve.priv, ana.pub, sealed)).toBeNull();
  });
  it("rejects a tampered message", async () => {
    const [ana, bob] = await Promise.all([createMessageKeys(), createMessageKeys()]);
    const sealed = await seal(ana.priv, bob.pub, "bonjour");
    const bytes = Uint8Array.from(atob(sealed.c), (c) => c.charCodeAt(0));
    bytes[0]! ^= 1;
    expect(await open(bob.priv, ana.pub, { ...sealed, c: btoa(String.fromCharCode(...bytes)) })).toBeNull();
  });
});
