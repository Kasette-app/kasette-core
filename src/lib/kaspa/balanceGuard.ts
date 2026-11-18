"use client";

import { kaspa } from "@/lib/kaspa";

/** What a Kastle payload self-send must carry, plus a small margin for the fee. */
export const PAYLOAD_CARRIER_KAS = 0.2;
const MARGIN_KAS = 0.001;

/**
 * Whether the wallet can carry a payload self-send right now. Unknown balance
 * (offline, API down) lets the send through: the wallet still checks.
 */
export async function hasCarrierBalance(): Promise<boolean> {
  try {
    const info = await kaspa.wallet.getInfo();
    if (!info) return true;
    return info.balanceKas >= PAYLOAD_CARRIER_KAS + MARGIN_KAS;
  } catch {
    return true;
  }
}
