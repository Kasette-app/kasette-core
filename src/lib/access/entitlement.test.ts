import { describe, expect, it, vi } from "vitest";

// These tests cover the paid rules; free access is tested in free-access.test.ts.
vi.mock("@/config/constants", async (orig) => ({ ...(await orig<object>()), FREE_ACCESS: false }));
import type { AccessPassState } from "@/lib/kaspa/types";
import { entitlementFor } from "./entitlement";

const now = Date.UTC(2026, 10, 7);
const pass = (tier: AccessPassState["tier"], active = true): AccessPassState =>
  ({ tier, active, expiresAt: now + 10 * 86_400_000, startedAt: now - 86_400_000 }) as unknown as AccessPassState;

const track = (free?: boolean) => ({ requiredTier: "STANDARD" as const, maxQuality: "HIRES" as const, free });

describe("free releases", () => {
  it("plays whole, in standard quality, without any pass", () => {
    expect(entitlementFor(track(true), null, now)).toEqual({ kind: "full", quality: "STANDARD" });
  });

  it("still plays whole when the pass has expired or is too low", () => {
    expect(entitlementFor(track(true), { ...pass("STANDARD"), expiresAt: now - 1 }, now)).toEqual({ kind: "full", quality: "STANDARD" });
    expect(entitlementFor(track(true), { ...pass("STANDARD"), active: false }, now)).toEqual({ kind: "full", quality: "STANDARD" });
  });

  it("gives a subscriber their own quality on it", () => {
    expect(entitlementFor(track(true), pass("HIRES"), now)).toEqual({ kind: "full", quality: "HIRES" });
  });

  it("leaves a paid release on the 30-second preview without a pass", () => {
    expect(entitlementFor(track(false), null, now)).toEqual({ kind: "preview", reason: "no-pass", needed: "STANDARD" });
  });

  it("plays a free podcast episode whole too", () => {
    expect(entitlementFor({ requiredTier: "STANDARD", maxQuality: "STANDARD", kind: "episode", free: true }, null, now)).toEqual({
      kind: "full",
      quality: "STANDARD",
    });
    expect(entitlementFor({ requiredTier: "STANDARD", maxQuality: "STANDARD", kind: "episode" }, null, now)).toEqual({
      kind: "preview",
      reason: "no-pass",
      needed: "STANDARD",
    });
  });
});

describe("the visitor's free listen", () => {
  it("plays the chosen track whole, in standard quality", () => {
    expect(entitlementFor(track(false), null, now, true)).toEqual({ kind: "full", quality: "STANDARD" });
  });

  it("does not unlock the other tracks", () => {
    expect(entitlementFor(track(false), null, now, false)).toEqual({ kind: "preview", reason: "no-pass", needed: "STANDARD" });
  });

  it("does not downgrade a subscriber", () => {
    expect(entitlementFor(track(false), pass("HIRES"), now, true)).toEqual({ kind: "full", quality: "HIRES" });
  });

  it("covers a track above the expired pass too", () => {
    expect(entitlementFor(track(false), { ...pass("STANDARD"), expiresAt: now - 1 }, now, true)).toEqual({ kind: "full", quality: "STANDARD" });
  });
});
