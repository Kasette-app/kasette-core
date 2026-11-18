/**
 * Legacy built-in key (roadmap, phase 13). It is no longer offered: the Kasette
 * wallet (kasetteWallet.ts) signs comments, messages and key requests by
 * itself. The module stays so that keys created before keep working — and
 * their tiny balance stays withdrawable — instead of being stranded.
 *
 *   - top up: from Kastle, `kasette:session:1:<owner>` sent to the key's
 *     address; that transaction also tells readers whose key it is;
 *   - comment: a self-send signed here with the official Kaspa SDK
 *     (WebAssembly, rusty-kaspa v2.1.0, ISC), submitted to a public node;
 *   - withdraw: everything back to the owner's Kastle address.
 *
 * The key stays in localStorage: never a seed phrase, never the Kastle key.
 * Clearing the browser loses what is left on it, hence small amounts.
 */
import { kasetteProvider, kasetteWalletUnlocked } from "./kasetteWallet";
import { recordSpend } from "@/lib/kaspa/spendLog";
import { usingKasetteWallet } from "./kastle";
import { NETWORK } from "@/config/constants";
import { api, clearApiCache } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";

const KEY = "kasette.session.key";
const OWNER = "kasette.session.owner";
export const SESSION_PREFIX = "kasette:session:1:";

/** Message when the built-in wallet is missing (the player offers a way to it). */
export const NO_SESSION_WALLET = "Ouvre ton compte Kasette (Préférences) pour signer sans passer par Kastle.";

type Sdk = typeof import("@/vendor/kaspa/kaspa");
/** Served as is from public/vendor/kaspa (the bundler cannot take the SDK's glue code). */
const SDK_URL = "/vendor/kaspa/kaspa.js";
let sdkPromise: Promise<Sdk> | null = null;
function sdk(): Promise<Sdk> {
  sdkPromise ??= (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ SDK_URL) as Promise<Sdk>).then(async (k) => {
    await k.default();
    return k;
  });
  return sdkPromise;
}

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** One connection for the whole visit: a comment should not pay a handshake each time. */
let rpcPromise: Promise<InstanceType<Sdk["RpcClient"]>> | null = null;
const CONNECT_TIMEOUT_MS = 8_000;

function connectRpc(): Promise<InstanceType<Sdk["RpcClient"]>> {
  rpcPromise ??= (async () => {
    const k = await sdk();
    const rpc = new k.RpcClient({ resolver: new k.Resolver(), networkId: NETWORK });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        rpc.connect(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Nœud Kaspa trop lent : réessaie.")), CONNECT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    return rpc;
  })().catch((e) => {
    rpcPromise = null;
    throw e;
  });
  return rpcPromise;
}

/** Drops the shared connection, so the next send picks another node. */
function forgetRpc(): void {
  const current = rpcPromise;
  rpcPromise = null;
  void current?.then((rpc) => rpc.disconnect().catch(() => {})).catch(() => {});
}
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};

export type SessionWallet = { address: string; owner: string };

/** The built-in wallet of this browser for `owner`, if one exists. */
export async function sessionWallet(owner: string): Promise<SessionWallet | null> {
  const key = read(KEY);
  if (!key || read(OWNER) !== owner) return null;
  const k = await sdk();
  return { address: new k.PrivateKey(key).toAddress(NETWORK).toString(), owner };
}

/** Creates the built-in wallet for `owner` (replaces any other one in this browser). */
export async function createSessionWallet(owner: string): Promise<SessionWallet> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(KEY, hex);
  localStorage.setItem(OWNER, owner);
  return (await sessionWallet(owner))!;
}

/** Balance of the built-in wallet, in KAS. */
export async function sessionBalance(address: string): Promise<number> {
  // Never from the browser cache: a top-up must show as soon as it lands.
  const r = await api<{ balance: number }>(`/addresses/${encodeURIComponent(address)}/balance`, { cache: "no-store" });
  return r.balance / 1e8;
}

/** Tops the built-in wallet up from Kastle (one signature), registering whose it is. */
export async function topUpSession(w: SessionWallet, kas: number): Promise<string> {
  try {
    const txId = await requireKastle().sendKaspa(w.address, Math.round(kas * 1e8), { payload: toHex(SESSION_PREFIX + w.owner) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Signs and submits a transaction from the built-in wallet: self-send with `payload`, or everything to `to`. */
async function spend(payload: string | null, to?: string): Promise<string> {
  const key = read(KEY);
  if (!key) throw new Error("Pas de wallet intégré dans ce navigateur.");
  const k = await sdk();
  const priv = new k.PrivateKey(key);
  const address = priv.toAddress(NETWORK).toString();
  const rpc = await connectRpc();
  try {
    const { entries } = await rpc.getUtxosByAddresses([address]);
    if (!entries.length) throw new Error("Wallet intégré vide : recharge-le depuis Kastle.");
    const created = await k.createTransactions({
      entries,
      outputs: [],
      changeAddress: to ?? address,
      priorityFee: 0n,
      networkId: NETWORK,
      ...(payload && { payload: toHex(payload) }),
    });
    const { transactions } = created;
    // What it really cost: the network fee of the batch (a self-send moves nothing).
    const fee = Number((created as { summary?: { fees?: bigint } }).summary?.fees ?? 0n);
    let txId = "";
    for (const tx of transactions) {
      tx.sign([priv]);
      txId = await tx.submit(rpc);
    }
    if (txId) recordSpend({ to: to ?? address, sompi: fee, feeSompi: fee, payload: payload ?? "", txId });
    clearApiCache();
    return txId;
  } catch (e) {
    // A stale connection looks like a failed send: drop it so the retry goes elsewhere.
    forgetRpc();
    throw e;
  }
}

/**
 * A comment, hide or message (payload) signed by the built-in wallet, without
 * Kastle. One quick retry: right after another send, the coins it spent may
 * not be settled yet.
 */
export async function sendFromSession(payload: string): Promise<string> {
  try {
    return await spend(payload);
  } catch (first) {
    await new Promise((r) => setTimeout(r, 1_200));
    try {
      return await spend(payload);
    } catch {
      throw first;
    }
  }
}

/** Sends everything left on the built-in wallet back to its owner. */
export const withdrawSession = (w: SessionWallet) => spend(null, w.owner);

/** Forgets the key (after a withdrawal). */
export function forgetSession() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(OWNER);
}

/** Whether this browser should sign comments with the built-in wallet. */
export const sessionEnabled = () => Boolean(read(KEY)) || (usingKasetteWallet() && kasetteWalletUnlocked());

/** The built-in wallet's key for `owner`, for a backup. */
export const sessionKeyOf = (owner: string): string | null => (read(OWNER) === owner ? read(KEY) : null);

/** Puts a backed-up built-in wallet key back in this browser. */
export function restoreSessionKey(owner: string, key: string) {
  localStorage.setItem(KEY, key);
  localStorage.setItem(OWNER, owner);
}

/** The address that signed `message` (any Kaspa key), or null: used to check listening receipts. */
export async function signedBy(message: string, signature: string, publicKey: string): Promise<string | null> {
  try {
    const k = await sdk();
    if (!k.verifyMessage({ message, signature, publicKey })) return null;
    return new k.PublicKey(publicKey).toAddress(NETWORK).toString();
  } catch {
    return null;
  }
}

/**
 * Signs `message` with the built-in wallet's key (no Kastle prompt), for the
 * key gateway: it checks the signature, then whose built-in wallet it is.
 */
export async function signWithSession(message: string): Promise<{ signature: string; publicKey: string; address: string }> {
  const key = read(KEY);
  // The Kasette wallet signs by itself, without a window: no built-in wallet needed.
  if (!key && usingKasetteWallet() && kasetteWalletUnlocked()) {
    const [{ address, publicKey }, signature] = await Promise.all([kasetteProvider.getAccount(), kasetteProvider.signMessage(message)]);
    return { signature, publicKey, address };
  }
  if (!key) {
    // No built-in key: the wallet in the browser signs this one request — Kastle
    // opens its window, or the Kasette wallet asks for its code. Without this,
    // a listener who never created the old built-in wallet could not play
    // anything published on Kasette.
    const kastle = requireKastle();
    const [{ address, publicKey }, signature] = await Promise.all([kastle.getAccount(), kastle.signMessage(message)]);
    return { signature, publicKey, address };
  }
  const k = await sdk();
  const priv = new k.PrivateKey(key);
  return {
    signature: k.signMessage({ message, privateKey: priv }),
    publicKey: priv.toPublicKey().toString(),
    address: priv.toAddress(NETWORK).toString(),
  };
}
