import { describe, expect, it } from "vitest";
import { TIERS } from "@/config/constants";
import { PASS_PRICES_SOMPI, PASS_VERSIONS, passPricesOf, redeemScript } from "./covenant";

const TREASURY = "kaspatest:qqf7j0yfz7ps5y7rjwdj5aqqhnfxgdlsttdtrcl9hltszqzzyc4kzfqv6ezzl";
const state = { owner: "11".repeat(32), tier: 1 as const, expires: 123_456 };

describe("AccessPass covenant versions", () => {
  it("sells at the latest version's prices, which match TIERS", () => {
    expect(PASS_VERSIONS[0]).toBe(4);
    expect(PASS_PRICES_SOMPI).toEqual([150, 225, 300].map((k) => k * 1e8));
    expect([TIERS.STANDARD.priceKas, TIERS.LOSSLESS.priceKas, TIERS.HIRES.priceKas].map((k) => k * 1e8)).toEqual([...PASS_PRICES_SOMPI]);
  });

  it("keeps recognising older passes at their own prices", () => {
    expect(passPricesOf(3)).toEqual([125, 175, 225].map((k) => k * 1e8));
  });

  it("gives each version its own script, so passes of different versions never collide", () => {
    const scripts = PASS_VERSIONS.map((v) => redeemScript(TREASURY, state, v));
    expect(new Set(scripts).size).toBe(PASS_VERSIONS.length);
    expect(redeemScript(TREASURY, state)).toBe(scripts[0]);
  });
});
