/**
 * Publication grants: Kasette pays the first releases instead of asking the
 * artist for KAS.
 *
 * On chain, a release is registered by a transaction the artist's own wallet
 * signs — that signature is what makes the page theirs, so the treasury cannot
 * sign in their place without taking ownership of their music. What it can do
 * is fund the wallet: one grant of 1 KAS covers five publications (0.2 KAS of
 * storage value each) plus their network fees, and the artist publishes from
 * the studio like anyone else.
 *
 * A grant is a public transaction from the treasury, `kasette:grant:1:` in its
 * payload, so anyone can check who was funded and when.
 */
import { KaspaError } from "../types";
import { isAddress } from "../address";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { TREASURY_ADDRESS } from "./statements";
import { tr } from "@/lib/i18n";

const PREFIX = "kasette:grant:1:";
const TREASURY = "kasette:grant:";
/** 1 KAS: five publications and their fees. */
export const GRANT_SOMPI = 100_000_000;

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { amount?: number | string | null; script_public_key_address?: string | null }[] | null;
};

export type Grant = { txId: string; to: string; kas: number; at: number; note?: string };

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}

export const isKaspaAddress = (value: string) => isAddress(value);

/**
 * Treasury side: sends `kas` to `to` so the artist can register their releases.
 * Signed by the connected Kastle wallet, which must be the treasury's.
 */
export async function grantPublication(to: string, kas = 1, note?: string): Promise<string> {
  const address = to.trim();
  if (!isKaspaAddress(address)) throw new KaspaError("NOT_IMPLEMENTED", tr("err.invalidKaspaAddress"));
  if (!(kas > 0)) throw new KaspaError("NOT_IMPLEMENTED", tr("err.invalidAmount"));
  if (address === TREASURY_ADDRESS) throw new KaspaError("NOT_IMPLEMENTED", tr("err.thatSTheTreasury"));
  try {
    const txId = await requireKastle().sendKaspa(address, Math.round(kas * 1e8), {
      payload: toHex(`${PREFIX}${(note ?? "").slice(0, 80)}`),
    });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Every grant the treasury has sent, most recent first. */
export async function listGrants(): Promise<Grant[]> {
  const txs = (await fullTransactions<ApiTx>(TREASURY_ADDRESS)).filter((tx) => tx.is_accepted);
  const grants: Grant[] = [];
  for (const tx of txs) {
    const payload = text(tx.payload);
    if (!payload?.startsWith(TREASURY)) continue;
    if (tx.inputs?.[0]?.previous_outpoint_address !== TREASURY_ADDRESS) continue;
    const out = tx.outputs?.find((o) => o.script_public_key_address && o.script_public_key_address !== TREASURY_ADDRESS);
    if (!out?.script_public_key_address) continue;
    const sompi = Number(out.amount ?? 0);
    if (!sompi) continue;
    grants.push({
      txId: tx.transaction_id,
      to: out.script_public_key_address,
      kas: sompi / 1e8,
      at: tx.accepting_block_time ?? tx.block_time ?? 0,
      note: payload.slice(PREFIX.length) || undefined,
    });
  }
  return grants.sort((a, b) => b.at - a.at);
}

/** True when this address already received a grant (one per artist is enough). */
export async function alreadyGranted(address: string): Promise<Grant | undefined> {
  const grants = await listGrants().catch(() => []);
  return grants.find((g) => g.to === address.trim());
}
