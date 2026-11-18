import { describe, expect, it } from "vitest";
// @ts-expect-error: plain ES module of the gateway, no types.
import * as gw from "../../../gateway/pass.mjs";
import {
  PASS_VERSIONS,
  encodeAddress,
  passPricesOf,
  passScriptPublicKey,
  pubkeyOfAddress,
  redeemScript,
  toHex,
} from "../kaspa/testnet/covenant";

// Two Schnorr addresses built from fixed keys.
const owner = encodeAddress("kaspa", 0, Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const treasuryAddress = encodeAddress("kaspa", 0, Uint8Array.from({ length: 32 }, (_, i) => 200 - i));
const ownerKey = pubkeyOfAddress(owner);
const treasuryKey = pubkeyOfAddress(treasuryAddress);
const expires = 500_000_000;

/** A pass transaction as the Kaspa REST API returns it. */
function passTx({ tier = 3, version = 4, amount = passPricesOf(4)[2]!, to = treasuryAddress, script }: { tier?: 1 | 2 | 3; version?: 1 | 2 | 3 | 4; amount?: number; to?: string; script?: string } = {}) {
  const pass = script ?? passScriptPublicKey(redeemScript(treasuryKey, { owner: ownerKey, tier, expires }, version));
  return { outputs: [{ script_public_key_address: to, amount }, { script_public_key: pass, amount: 20_000_000 }] };
}

describe("gateway pass check", () => {
  it("builds the same scripts as the site", () => {
    expect(gw.pubkeyOfAddress(owner)).toBe(ownerKey);
    expect(gw.blake2b256(new Uint8Array(300).fill(7)).length).toBe(32);
    for (const v of PASS_VERSIONS) {
      for (const tier of [1, 2, 3] as const) {
        const site = redeemScript(treasuryKey, { owner: ownerKey, tier, expires }, v);
        expect(gw.redeemScript(treasuryKey, { owner: ownerKey, tier, expires }, v)).toBe(site);
        expect(gw.passScriptPublicKey(site)).toBe(passScriptPublicKey(site));
      }
    }
    expect(toHex(gw.blake2b256(new Uint8Array(0)))).toBe(
      "0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8",
    );
  });

  it("accepts a genuine pass at its price", () => {
    expect(gw.genuinePass(passTx(), { owner, treasuryAddress, tier: "HIRES", expires })).toBe(4);
    const v3 = passTx({ tier: 2, version: 3, amount: passPricesOf(3)[1]! });
    expect(gw.genuinePass(v3, { owner, treasuryAddress, tier: "LOSSLESS", expires })).toBe(3);
  });

  it("refuses a payload that the covenant does not back", () => {
    const args = { owner, treasuryAddress, tier: "HIRES", expires };
    // Paid 1 sompi.
    expect(gw.genuinePass(passTx({ amount: 1 }), args)).toBeNull();
    // Paid someone else.
    expect(gw.genuinePass(passTx({ to: owner }), args)).toBeNull();
    // No covenant output, or one for another state.
    expect(gw.genuinePass(passTx({ script: "aa20" + "00".repeat(32) + "87" }), args)).toBeNull();
    expect(gw.genuinePass(passTx({ tier: 1, amount: passPricesOf(4)[2]! }), args)).toBeNull();
    expect(gw.genuinePass(passTx(), { ...args, expires: expires + 1 })).toBeNull();
    // Another holder's pass.
    expect(gw.genuinePass(passTx(), { ...args, owner: treasuryAddress })).toBeNull();
  });

  it("floors first-version payments at the lowest Standard price", () => {
    expect(gw.MIN_STANDARD_SOMPI).toBe(Math.min(...PASS_VERSIONS.map((v) => passPricesOf(v)[0]!)));
  });
});
