/**
 * Shared register of artist requests ("pokes") on testnet-10, in the spirit
 * of the Huntited registry: each poke or withdrawal is a small transaction
 * from the listener's own wallet to the Kasette request address, with the
 * payload `kasette:poke:1:<P|U>:<handle>:<name>` (P poke, U withdraw).
 *
 * Counting: one voice per wallet and per artist, the wallet's latest action
 * wins. Artists are matched on a normalized name (case, accents,
 * punctuation). Anyone can recount from the chain.
 */
import { SUBSCRIPTION_COVENANT_ADDRESS } from "@/config/constants";
import { artistKey } from "@/lib/artistKey";
import { KaspaError } from "../types";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { isAddress } from "../address";

/** Where requests are sent (a public address, not a secret); defaults to the payment address. */
export const REQUEST_ADDRESS: string = process.env.NEXT_PUBLIC_KASETTE_REQUEST_ADDRESS || SUBSCRIPTION_COVENANT_ADDRESS;
/** Smallest amount Kastle sends (0.2 KAS of test). */
const REQUEST_SOMPI = 20_000_000;
const PREFIX = "kasette:poke:1:";


export type ArtistRequest = {
  key: string;
  /** Name as last typed by a requester. */
  name: string;
  /** X handle, when a requester gave one. */
  handle?: string;
  /** Wallets currently requesting this artist. */
  requesters: string[];
};

type ApiTx = {
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
};

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");

function decode(hex: string | null | undefined) {
  if (!hex || hex.length % 2) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
  if (!text.startsWith(PREFIX)) return null;
  const [action, handle, ...rest] = text.slice(PREFIX.length).split(":");
  const name = rest.join(":").trim();
  if ((action !== "P" && action !== "U") || !name || !artistKey(name)) return null;
  return { on: action === "P", handle: handle || undefined, name };
}

/** Every artist currently requested, most requested first. */
export async function listRequests(): Promise<ArtistRequest[]> {
  const txs = await fullTransactions<ApiTx>(REQUEST_ADDRESS);
  const latest = new Map<string, { on: boolean; name: string; handle?: string; at: number }>();
  const ordered = txs.filter((tx) => tx.is_accepted).sort((a, b) => (a.accepting_block_time ?? a.block_time ?? 0) - (b.accepting_block_time ?? b.block_time ?? 0));
  for (const tx of ordered) {
    const meta = decode(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    if (!meta || !from) continue;
    latest.set(`${artistKey(meta.name)}|${from}`, { ...meta, at: tx.accepting_block_time ?? tx.block_time ?? 0 });
  }
  const byArtist = new Map<string, ArtistRequest>();
  for (const [id, r] of latest) {
    if (!r.on) continue;
    const [key, from] = id.split("|") as [string, string];
    const entry = byArtist.get(key) ?? { key, name: r.name, requesters: [] };
    entry.requesters.push(from);
    entry.name = r.name;
    if (r.handle) entry.handle = r.handle;
    byArtist.set(key, entry);
  }
  return [...byArtist.values()].sort((a, b) => b.requesters.length - a.requesters.length);
}

/** Sends a poke (`on`) or a withdrawal for `name`; Kastle asks the listener to approve. Returns the transaction id. */
export async function sendRequest(name: string, handle: string | undefined, on: boolean): Promise<string> {
  if (!isAddress(REQUEST_ADDRESS)) {
    throw new KaspaError("NOT_IMPLEMENTED", "Adresse des demandes non configurée (NEXT_PUBLIC_KASETTE_REQUEST_ADDRESS).");
  }
  const payload = toHex(`${PREFIX}${on ? "P" : "U"}:${handle ?? ""}:${name.trim().slice(0, 80)}`);
  try {
    const txId = await requireKastle().sendKaspa(REQUEST_ADDRESS, REQUEST_SOMPI, { payload });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}
