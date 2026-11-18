import { describe, expect, it } from "vitest";
import { entitlementFor } from "./entitlement";

describe("free access (FREE_ACCESS)", () => {
  it("plays every track in full, in standard quality, without a pass", () => {
    const track = { requiredTier: "HIRES", maxQuality: "HIRES", kind: "music", free: false } as Parameters<typeof entitlementFor>[0];
    expect(entitlementFor(track, null, Date.now())).toEqual({ kind: "full", quality: "STANDARD" });
  });
});
