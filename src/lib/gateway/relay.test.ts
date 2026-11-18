import { describe, expect, it } from "vitest";
// @ts-expect-error: plain JavaScript module of the gateway, no type declarations.
import { DAILY_OTHER, MONTHLY, batchRoot, rejectReason, relayMessage, sha256, usage, withinQuota } from "../../../gateway/relay.mjs";
import { relayMessageFor, sha256Hex } from "./relay";

const NOW = Date.UTC(2026, 10, 10, 12);
const msg = (n: number) => `kasette:msg:1:{"t":"x","n":"${n}","c":"y"}`;

describe("relay rules (gateway)", () => {
  it("accepts a fresh, matching, relayable action", () => {
    const text = msg(1);
    expect(rejectReason(text, relayMessage(text, NOW), NOW)).toBeNull();
  });

  it("refuses a payload that doesn't match its signed hash, a stale one, or an unrelayed kind", () => {
    expect(rejectReason(msg(2), relayMessage(msg(1), NOW), NOW)).toMatch(/correspond/);
    expect(rejectReason(msg(1), relayMessage(msg(1), NOW - 10 * 60_000), NOW)).toMatch(/expirée/);
    const vote = "kasette:nodevote:1:abc";
    expect(rejectReason(vote, relayMessage(vote, NOW), NOW)).toMatch(/pas relayé/);
  });

  it("counts comments and messages per month, other actions per day, by tier", () => {
    const records = Array.from({ length: MONTHLY.STANDARD }, (_, i) => ({ from: "a", at: NOW - i * 60_000, text: msg(i) }));
    expect(withinQuota(records, "a", "STANDARD", msg(0), NOW)).toBe(false);
    expect(withinQuota(records, "a", "HIRES", msg(0), NOW)).toBe(true);
    expect(withinQuota(records, "b", "STANDARD", msg(0), NOW)).toBe(true);
    // Last month's messages don't count this month.
    const old = records.map((r) => ({ ...r, at: Date.UTC(2026, 9, 15) }));
    expect(usage(old, "a", "STANDARD", NOW).left).toBe(MONTHLY.STANDARD);
    const keys = Array.from({ length: DAILY_OTHER }, () => ({ from: "a", at: NOW, text: "kasette:mkey:1:k" }));
    expect(withinQuota(keys, "a", "STANDARD", "kasette:mkey:1:k", NOW)).toBe(false);
    expect(withinQuota(keys, "a", "STANDARD", msg(0), NOW)).toBe(true);
  });

  it("anchors the same root whatever the order of the ids", () => {
    expect(batchRoot(["b", "a", "c"])).toBe(batchRoot(["c", "b", "a"]));
  });
});

describe("relay client", () => {
  it("signs the same message as the gateway checks", async () => {
    const text = msg(3);
    expect(await sha256Hex(text)).toBe(sha256(text));
    expect(await relayMessageFor(text, NOW)).toBe(relayMessage(text, NOW));
  });
});

describe("free access quota (gateway)", () => {
  it("gives a non-subscriber 200 comments and messages a month and 10 other actions a day", () => {
    const now = Date.UTC(2026, 10, 18);
    expect(MONTHLY.FREE).toBe(200);
    expect(usage([], "kaspa:x", "FREE", now)).toMatchObject({ limit: 200, left: 200, otherLeft: 10 });
    expect(usage([], "kaspa:x", "STANDARD", now)).toMatchObject({ limit: 500, otherLeft: DAILY_OTHER });
  });
});
