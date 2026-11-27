import { describe, expect, it } from "vitest";
// @ts-expect-error: plain JavaScript module of the gateway, no type declarations.
import { MAX_KEYS, accountTag, applyCount, emptyDay, pruneUsage } from "../../../gateway/usage.mjs";

describe("anonymous usage counts (gateway)", () => {
  it("counts visits, accounts, listens and seconds", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "visit", page: "/catalog/" })).toBeNull();
    expect(applyCount(d, { kind: "visit", page: "/catalog" })).toBeNull();
    expect(applyCount(d, { kind: "account" })).toBeNull();
    expect(applyCount(d, { kind: "listen", track: "tr-km-digital-lemonade" })).toBeNull();
    expect(applyCount(d, { kind: "seconds", n: 120 })).toBeNull();
    expect(d).toMatchObject({ visits: 2, accounts: 1, listens: 1, seconds: 120, pages: { "/catalog": 2 }, tracks: { "tr-km-digital-lemonade": 1 } });
  });

  it("refuses what could carry anything else than a page or a track", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "visit", page: "/?email=a@b.c" })).not.toBeNull();
    expect(applyCount(d, { kind: "listen", track: "a b" })).not.toBeNull();
    expect(applyCount(d, { kind: "seconds", n: 10_000 })).not.toBeNull();
    expect(applyCount(d, { kind: "other" })).not.toBeNull();
    expect(d.visits + d.listens + d.seconds).toBe(0);
  });

  it("keeps a bounded number of pages per day", () => {
    const d = emptyDay();
    for (let i = 0; i < MAX_KEYS + 10; i++) applyCount(d, { kind: "visit", page: `/p${i}` });
    expect(Object.keys(d.pages)).toHaveLength(MAX_KEYS);
    expect(d.visits).toBe(MAX_KEYS + 10);
  });

  it("tags an account without revealing it, and prunes old days", () => {
    expect(accountTag("kaspa:abc")).toMatch(/^[0-9a-f]{16}$/);
    expect(accountTag("kaspa:abc")).not.toContain("abc");
    const u: Record<string, unknown> = { "2020-01-01": emptyDay(), [new Date().toISOString().slice(0, 10)]: emptyDay() };
    pruneUsage(u);
    expect(Object.keys(u)).toHaveLength(1);
  });
});

describe("account window and visit sources (gateway)", () => {
  it("counts the account window and where visits come from", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "prompt" })).toBeNull();
    expect(applyCount(d, { kind: "prompt" })).toBeNull();
    expect(applyCount(d, { kind: "promptOk" })).toBeNull();
    expect(applyCount(d, { kind: "visit", page: "/", ref: "x.com" })).toBeNull();
    expect(applyCount(d, { kind: "visit", page: "/catalog" })).toBeNull();
    expect(d).toMatchObject({ prompts: 2, promptsOk: 1, visits: 2, refs: { "x.com": 1 } });
  });

  it("refuses a source that is more than a site name", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "visit", page: "/", ref: "https://x.com/user/status/1" })).not.toBeNull();
    expect(d.visits).toBe(0);
  });
});

describe("account window tunnel (gateway)", () => {
  it("counts opens, steps, accounts and secured methods without naming anyone", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "walletOpen" })).toBeNull();
    expect(applyCount(d, { kind: "walletStep", step: "code" })).toBeNull();
    expect(applyCount(d, { kind: "walletStep", step: "passkey" })).toBeNull();
    expect(applyCount(d, { kind: "walletAccount" })).toBeNull();
    expect(applyCount(d, { kind: "walletSecured", method: "passkey" })).toBeNull();
    expect(applyCount(d, { kind: "walletSecured", method: "words" })).toBeNull();
    expect(d).toMatchObject({
      walletOpens: 1,
      walletAccounts: 1,
      walletSecured: 2,
      walletSteps: { code: 1, passkey: 1 },
      walletSecuredBy: { passkey: 1, words: 1 },
    });
  });

  it("refuses anything that could carry more than a short step name", () => {
    const d = emptyDay();
    expect(applyCount(d, { kind: "walletStep", step: "a@b.c" })).not.toBeNull();
    expect(applyCount(d, { kind: "walletStep", step: "x".repeat(30) })).not.toBeNull();
    expect(applyCount(d, { kind: "walletSecured", method: "other" })).not.toBeNull();
    expect(d.walletSteps).toEqual({});
    expect(d.walletSecured).toBe(0);
  });
});
