/**
 * Simulated AccessPass covenant. Applies the rules the SilverScript covenant
 * will enforce on-chain:
 *   - mint: requires a confirmed payment of the tier price, one pass per owner;
 *   - renew: new expiry = max(now, expiresAt) + 30 days, tier may change;
 *   - revoke: issuer-only, sets `active` to false;
 *   - no transfer: there is deliberately no `transfer` entry point.
 */
import { DAY_MS, SUBSCRIPTION_DAYS, TIERS } from "@/config/constants";
import type { AccessPassProvider } from "../providers";
import { type AccessPassState, KaspaError, type Tier, type TxReceipt } from "../types";
import { now } from "./clock";
import { readLedger, updateLedger } from "./ledger";
import { sleep } from "./storage";

function checkPayment(owner: string, tier: Tier, payment: TxReceipt) {
  if (payment.status !== "confirmed" || payment.from !== owner) {
    throw new KaspaError("NETWORK", "Paiement non confirmé ou émis par un autre wallet.");
  }
  if (payment.amountKas < TIERS[tier].priceKas) {
    throw new KaspaError("INSUFFICIENT_FUNDS", "Montant inférieur au prix du palier.");
  }
}

export const mockAccessPass: AccessPassProvider = {
  kind: "mock",

  async getState(owner) {
    return readLedger().passes[owner] ?? null;
  },

  async mint(owner, tier, payment) {
    checkPayment(owner, tier, payment);
    await sleep(500);
    const issuedAt = now();
    const pass: AccessPassState = {
      owner,
      tier,
      issuedAt,
      expiresAt: issuedAt + SUBSCRIPTION_DAYS * DAY_MS,
      pricePaidKas: payment.amountKas,
      active: true,
    };
    updateLedger((l) => {
      l.passes[owner] = pass;
    });
    return pass;
  },

  async renew(owner, tier, payment) {
    checkPayment(owner, tier, payment);
    const current = readLedger().passes[owner];
    if (!current) throw new KaspaError("NO_PASS", "Aucun AccessPass à renouveler.");
    await sleep(500);
    const pass: AccessPassState = {
      ...current,
      tier,
      expiresAt: Math.max(now(), current.expiresAt) + SUBSCRIPTION_DAYS * DAY_MS,
      pricePaidKas: payment.amountKas,
      active: true,
    };
    updateLedger((l) => {
      l.passes[owner] = pass;
    });
    return pass;
  },

  async revoke(owner) {
    const current = readLedger().passes[owner];
    if (!current) throw new KaspaError("NO_PASS", "Aucun AccessPass à révoquer.");
    const pass = { ...current, active: false };
    updateLedger((l) => {
      l.passes[owner] = pass;
    });
    return pass;
  },
};
