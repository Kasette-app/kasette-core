/**
 * AccessPass covenant transactions on testnet-10, built in the browser and
 * signed by Kastle (see covenant.ts for the script, covenants/README.md for
 * the rules).
 *
 *   mint:  a plain transaction of the listener: output 0 pays the tier price
 *          to the treasury, output 1 locks the deposit in the pass (P2SH).
 *   renew: same two outputs, plus the current pass as an extra input whose
 *          signature script we fill in (the covenant needs no signature);
 *          Kastle signs only the listener's own inputs.
 *   close: once the pass has expired, its deposit goes back to the owner.
 *          Nobody signs: the site broadcasts it through the REST API.
 *
 * The payload `kasette:2:<ACTION>:<TIER>:<expires>` lets anyone rebuild the
 * pass script from the chain: owner = the address that paid, tier and
 * expiry from the payload, checked against the hash of output 1.
 */
import { NETWORK, TIERS } from "@/config/constants";
import { KaspaError, type KaspaAddress, type Tier, type TxReceipt } from "../types";
import { api, cached, fullTransactions } from "./chain";
import {
  MAX_CLOSE_FEE,
  PASS_PERIOD_DAA,
  PASS_VERSIONS,
  type PassVersion,
  closeSignatureScript,
  PASS_PRICES_SOMPI,
  passPricesOf,
  type PassState,
  passAddress,
  passScriptPublicKey,
  pubkeyOfAddress,
  redeemScript,
  renewSignatureScript,
  renewedExpiry,
} from "./covenant";
import { kastleSendError, requireKastle } from "./kastle";
import { ADDRESS_PREFIX } from "../address";

/** Sompi locked in the pass output, returned by `close` after expiry. */
/**
 * Value locked in the pass UTXO, returned when the pass is closed. A covenant
 * output cannot be empty, so it is not zero — but it is kept at the smallest
 * amount Kasette moves elsewhere (0.2 KAS), not a 1 KAS "caution" the listener
 * would have to immobilise.
 */
export const PASS_DEPOSIT_SOMPI = 20_000_000;
/**
 * Fee for the covenant input added after Kastle priced the transaction. Its
 * compute mass is ~1 000 grams and testnet-10 asked 100 sompi per gram
 * (first renewal, 29 Oct 2026: 85 100 sompi missing); twice that, for margin.
 */
const COVENANT_INPUT_FEE = 200_000;
/** Lock time a little behind the tip, so the renewal is valid as soon as it is broadcast. */
const LOCK_TIME_MARGIN = 100;

const TIER_NUM: Record<Tier, PassState["tier"]> = { STANDARD: 1, LOSSLESS: 2, HIRES: 3 };

export const PASS_PAYLOAD_PREFIX = "kasette:2:";

/** Statement carried by a pass transaction (see statements.ts): `…:L{"p":…,"t":…,"a":{…}}`. */
export type CarriedStatement = { period: string; tier: Tier; seconds: Record<string, number> };

export function passPayload(action: TxReceipt["action"], tier: Tier, expires: number, statement?: CarriedStatement): string {
  const carried = statement && Object.keys(statement.seconds).length ? `:L${JSON.stringify({ p: statement.period, t: statement.tier, a: statement.seconds })}` : "";
  const text = `${PASS_PAYLOAD_PREFIX}${action}:${tier}:${expires}${carried}`;
  return [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getVirtualDaa(): Promise<number> {
  return Number((await cached<{ virtualDaaScore: string }>("/info/blockdag", 1_000)).virtualDaaScore);
}

/** A pass found on chain: its state and the UTXO holding it. */
export type OnChainPass = {
  state: PassState;
  version: PassVersion;
  tier: Tier;
  txId: string;
  index: number;
  amount: number;
  blockDaaScore: number;
  address: string;
};

type ApiUtxo = {
  outpoint: { transactionId: string; index: number };
  utxoEntry: { amount: string; blockDaaScore: string };
};

/** Unspent pass output at `address`, from transaction `txId`, or null if it was spent. */
async function unspent(address: string, txId: string): Promise<ApiUtxo | null> {
  const utxos = await api<ApiUtxo[]>(`/addresses/${encodeURIComponent(address)}/utxos`);
  return utxos.find((u) => u.outpoint.transactionId === txId) ?? null;
}

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
  outputs?: { script_public_key?: string | null; script_public_key_address?: string | null; amount: number; index?: number }[] | null;
};

function decodePassPayload(hex: string | null | undefined) {
  if (!hex || hex.length % 2) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
  if (!text.startsWith(PASS_PAYLOAD_PREFIX)) return null;
  const [action, tier, expires] = text.slice(PASS_PAYLOAD_PREFIX.length).split(":");
  if ((action !== "MINT" && action !== "RENEW") || !(tier! in TIERS) || !/^\d+$/.test(expires ?? "")) return null;
  return { action, tier: tier as Tier, expires: Number(expires) };
}

/**
 * The listener's current pass: the latest accepted mint or renewal they paid
 * whose output 1 really is the pass script for the announced state and whose
 * output 0 paid the treasury, if that output is still unspent.
 *
 * Limits: only transactions funded by the owner are seen (a pass renewed as
 * a gift by someone else is not followed yet), and a mint is trusted when its
 * expiry is at most one period after the current DAA score.
 */
export async function findPass(owner: KaspaAddress, treasuryAddress: string): Promise<OnChainPass | null> {
  const ownerKey = pubkeyOfAddress(owner);
  const treasury = pubkeyOfAddress(treasuryAddress);
  const [txs, daa] = await Promise.all([
    fullTransactions<ApiTx>(owner),
    getVirtualDaa(),
  ]);
  const candidates = txs
    .filter((tx) => tx.is_accepted && tx.inputs?.some((i) => i.previous_outpoint_address === owner))
    .map((tx) => ({ tx, meta: decodePassPayload(tx.payload) }))
    .filter((c): c is { tx: ApiTx; meta: NonNullable<ReturnType<typeof decodePassPayload>> } => c.meta !== null)
    .sort((a, b) => (b.tx.accepting_block_time ?? b.tx.block_time ?? 0) - (a.tx.accepting_block_time ?? a.tx.block_time ?? 0));

  for (const { tx, meta } of candidates) {
    const state: PassState = { owner: ownerKey, tier: TIER_NUM[meta.tier], expires: meta.expires };
    if (meta.action === "MINT" && meta.expires > daa + PASS_PERIOD_DAA) continue;
    const [paid, pass] = [tx.outputs?.[0], tx.outputs?.[1]];
    const version = PASS_VERSIONS.find((v) => pass?.script_public_key === passScriptPublicKey(redeemScript(treasury, state, v)));
    if (!pass || !version) continue;
    const redeem = redeemScript(treasury, state, version);
    // Each pass at the prices of its own script version (a v3 pass paid 125 KAS, not v4's 150).
    if (!paid || paid.script_public_key_address !== treasuryAddress || paid.amount < passPricesOf(version)[state.tier - 1]!) continue;
    const address = passAddress(ADDRESS_PREFIX, redeem);
    const utxo = await unspent(address, tx.transaction_id);
    // Spent: renewed or closed since; an older pass may still be live.
    if (!utxo || utxo.outpoint.index !== 1) continue;
    return {
      state,
      version,
      tier: meta.tier,
      txId: tx.transaction_id,
      index: 1,
      amount: Number(utxo.utxoEntry.amount),
      blockDaaScore: Number(utxo.utxoEntry.blockDaaScore),
      address,
    };
  }
  return null;
}

/** Wall-clock estimate of a DAA score (10 per second). */
export const daaToMs = (score: number, daaNow: number, msNow = Date.now()) => msNow + (score - daaNow) * 100;

type SafeTx = {
  version: number;
  inputs: Record<string, unknown>[];
  outputs: { value: string; scriptPublicKey: string }[];
  lockTime: string;
  [key: string]: unknown;
};

/** One unsigned transaction from Kastle paying `outputs` (refuses a batch: the pass must be a single transaction). */
async function build(outputs: { address: string; amount: string }[], payload: string): Promise<string> {
  let built;
  try {
    built = await requireKastle().buildTransaction(outputs, { payload });
  } catch (e) {
    throw kastleSendError(e);
  }
  if (built.transactions.length !== 1) {
    throw new KaspaError("NETWORK", "Trop de petites sommes dans le wallet : regroupe-les dans Kastle, puis réessaie.");
  }
  return built.transactions[0]!.txJson;
}

async function signAndSend(txJson: string, scripts?: { inputIndex: number }[]): Promise<string> {
  try {
    return await requireKastle().signAndBroadcastTx(NETWORK as "testnet-10", txJson, scripts);
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Mints a pass for `owner`; returns the transaction id and the new state. */
export async function mintPass(owner: KaspaAddress, treasuryAddress: string, tier: Tier, statement?: CarriedStatement) {
  const state: PassState = { owner: pubkeyOfAddress(owner), tier: TIER_NUM[tier], expires: (await getVirtualDaa()) + PASS_PERIOD_DAA };
  const redeem = redeemScript(pubkeyOfAddress(treasuryAddress), state);
  const txJson = await build(
    [
      { address: treasuryAddress, amount: String(PASS_PRICES_SOMPI[state.tier - 1]) },
      { address: passAddress(ADDRESS_PREFIX, redeem), amount: String(PASS_DEPOSIT_SOMPI) },
    ],
    passPayload("MINT", tier, state.expires, statement),
  );
  return { txId: await signAndSend(txJson), state };
}

/**
 * Renews `current` at `tier`. Kastle funds the price and the new deposit;
 * the old deposit, minus the extra fee of the covenant input, goes back to
 * the listener's change output.
 */
export async function renewPass(treasuryAddress: string, current: OnChainPass, tier: Tier, statement?: CarriedStatement) {
  const now = (await getVirtualDaa()) - LOCK_TIME_MARGIN;
  const state: PassState = { ...current.state, tier: TIER_NUM[tier], expires: renewedExpiry(current.state, now) };
  const treasury = pubkeyOfAddress(treasuryAddress);
  const oldRedeem = redeemScript(treasury, current.state, current.version);
  // The script requires the renewed pass to be the same script (same prices): it stays in its version.
  const redeem = redeemScript(treasury, state, current.version);
  const tx = JSON.parse(
    await build(
      [
        { address: treasuryAddress, amount: String(passPricesOf(current.version)[state.tier - 1]) },
        { address: passAddress(ADDRESS_PREFIX, redeem), amount: String(current.amount) },
      ],
      passPayload("RENEW", tier, state.expires, statement),
    ),
  ) as SafeTx;

  const change = tx.outputs[2];
  if (tx.outputs.length !== 3 || !change || tx.version !== 0) {
    throw new KaspaError("NETWORK", "Transaction de renouvellement inattendue : réessaie avec un peu plus de KAS de test.");
  }
  change.value = String(Number(change.value) + current.amount - COVENANT_INPUT_FEE);
  const owned = tx.inputs.map((_, i) => ({ inputIndex: i }));
  const template = tx.inputs[0]!;
  tx.inputs.push({
    ...template,
    transactionId: current.txId,
    index: current.index,
    sequence: "0",
    sigOpCount: 1,
    signatureScript: renewSignatureScript(oldRedeem, state.tier),
    utxo: {
      ...(template.utxo as Record<string, unknown>),
      address: current.address,
      amount: String(current.amount),
      scriptPublicKey: "0000" + passScriptPublicKey(oldRedeem),
      blockDaaScore: String(current.blockDaaScore),
      isCoinbase: false,
    },
  });
  tx.lockTime = String(now);
  // The lock time only applies when an input is not final.
  for (const input of tx.inputs) input.sequence = "0";
  return { txId: await signAndSend(JSON.stringify(tx), owned), state };
}

/** Fee of a close (one covenant input, ~1 100 grams at 100 sompi per gram, with margin). */
const CLOSE_FEE = 300_000;

/** Whether `pass` can be closed now (expired, and a script version that allows it). */
export const canClose = (pass: OnChainPass, daa: number) => pass.version >= 2 && daa >= pass.state.expires;

/**
 * Returns the deposit of an expired pass to its owner. The covenant checks
 * the destination, so no signature is needed: the transaction is sent as is.
 */
export async function closePass(pass: OnChainPass, treasuryAddress: string): Promise<string> {
  if (!canClose(pass, await getVirtualDaa())) {
    throw new KaspaError("NETWORK", "Ce pass n'est pas encore expiré : sa caution reste bloquée jusqu'à la fin de l'abonnement.");
  }
  const fee = Math.min(CLOSE_FEE, MAX_CLOSE_FEE);
  const redeem = redeemScript(pubkeyOfAddress(treasuryAddress), pass.state, pass.version);
  const { transactionId } = await api<{ transactionId: string }>("/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction: {
        version: 0,
        inputs: [
          {
            previousOutpoint: { transactionId: pass.txId, index: pass.index },
            signatureScript: closeSignatureScript(redeem),
            sequence: 0,
            sigOpCount: 1,
          },
        ],
        outputs: [{ amount: pass.amount - fee, scriptPublicKey: { version: 0, scriptPublicKey: `20${pass.state.owner}ac` } }],
        // The covenant requires tx.daa >= expires: the lock time proves it.
        lockTime: pass.state.expires,
        subnetworkId: "0".repeat(40),
      },
    }),
  });
  return transactionId;
}
