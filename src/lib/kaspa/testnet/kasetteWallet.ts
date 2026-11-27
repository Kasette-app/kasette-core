/**
 * Kasette wallet: a wallet inside the site, for phones and for anyone without
 * the Kastle extension. It speaks the same interface as Kastle
 * (KastleProvider), so publishing, paying, commenting and listening work the
 * same way, without a window to approve each time.
 *
 * - Created from 12 recovery words (BIP39), path m/44'/111111'/0'/0/0, the
 *   usual Kaspa account: the same words open it in Kastle too.
 * - An optional BIP39 passphrase (the "25th word") is supported: same words,
 *   other account. It is kept encrypted with the words, on a second line.
 * - The words are kept in this browser encrypted with the user's code
 *   (PBKDF2 → AES-GCM). Kasette's servers never see them.
 * - Once unlocked, the key stays for this tab only (sessionStorage).
 */
import { NETWORK } from "@/config/constants";
import { ADDRESS_PREFIX } from "../address";
import { decodeAddress, encodeAddress } from "./covenant";
import { KaspaError } from "../types";
import { clearApiCache } from "./chain";
import type { KastleProvider } from "./kastle";
import { tr } from "@/lib/i18n";

type Sdk = typeof import("@/vendor/kaspa/kaspa");
const SDK_URL = "/vendor/kaspa/kaspa.js";
let sdkPromise: Promise<Sdk> | null = null;
function sdk(): Promise<Sdk> {
  sdkPromise ??= (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ SDK_URL) as Promise<Sdk>).then(async (k) => {
    await k.default();
    return k;
  });
  return sdkPromise;
}

const STORE = "kasette.wallet";
const UNLOCKED = "kasette.wallet.key";
const PATH = "m/44'/111111'/0'/0/0";
type Stored = { address: string; salt: string; iv: string; data: string };

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const read = <T>(k: string, store: Storage | undefined): T | null => {
  try {
    return JSON.parse(store?.getItem(k) ?? "null") as T | null;
  } catch {
    return null;
  }
};
const local = () => (typeof window === "undefined" ? undefined : window.localStorage);
const session = () => (typeof window === "undefined" ? undefined : window.sessionStorage);

async function aesKey(code: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt: salt as BufferSource, iterations: 310_000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/**
 * What is kept encrypted: the words, then the passphrase on a second line when
 * there is one, then the account's path on a third line when it is not the
 * first account (older wallets have one or two lines and use the first).
 */
const packSecret = (words: string, passphrase = "", path = PATH) => {
  const w = words.trim().toLowerCase().split(/\s+/).join(" ");
  if (path !== PATH) return `${w}\n${passphrase}\n${path}`;
  return w + (passphrase ? `\n${passphrase}` : "");
};
const unpackSecret = (secret: string) => {
  const [words = "", passphrase = "", path = ""] = secret.split("\n");
  return { words, passphrase, path: /^m(\/\d+'?)+$/.test(path) ? path : PATH };
};

/**
 * The accounts one set of words can hold. Wallets number them in one of two
 * ways (the address index, or the account index), so both are offered; the
 * first account is the same in both.
 */
export const ACCOUNT_PATHS: { path: string; label: string }[] = [
  { path: PATH, label: "Compte 1" },
  ...[1, 2, 3, 4].flatMap((i) => [
    { path: `m/44'/111111'/0'/0/${i}`, label: tr("err.account", { a: i + 1 }) },
    { path: `m/44'/111111'/${i}'/0/0`, label: tr("err.accountOtherNumbering", { a: i + 1 }) },
  ]),
];

/** The address of each of those accounts, for the words (and passphrase) given. */
export async function accountsFromWords(words: string, passphrase = ""): Promise<{ path: string; label: string; address: string }[]> {
  const k = await sdk();
  let seed;
  try {
    seed = new k.XPrv(new k.Mnemonic(words.trim().toLowerCase().split(/\s+/).join(" ")).toSeed(passphrase || null));
  } catch {
    throw new Error("Ces mots ne forment pas une phrase de secours valide.");
  }
  return ACCOUNT_PATHS.map(({ path, label }) => ({ path, label, address: seed.derivePath(path).toPrivateKey().toAddress(NETWORK).toString() }));
}

async function keyFromWords(secret: string): Promise<{ priv: string; address: string; publicKey: string }> {
  const k = await sdk();
  const { words, passphrase, path } = unpackSecret(secret);
  const mnemonic = new k.Mnemonic(words.trim().toLowerCase().split(/\s+/).join(" "));
  const priv = new k.XPrv(mnemonic.toSeed(passphrase || null)).derivePath(path).toPrivateKey();
  return { priv: priv.toString(), address: priv.toAddress(NETWORK).toString(), publicKey: priv.toPublicKey().toString() };
}

/** Whether this browser holds a Kasette wallet. */
export const hasKasetteWallet = () => Boolean(read<Stored>(STORE, local()));
/**
 * Its address on this network, even locked. A wallet saved on testnet is the
 * same key on mainnet: its address is shown with the current prefix.
 */
export function kasetteWalletAddress(): string | null {
  const address = read<Stored>(STORE, local())?.address;
  if (!address) return null;
  try {
    const { prefix, version, payload } = decodeAddress(address);
    return prefix === ADDRESS_PREFIX ? address : encodeAddress(ADDRESS_PREFIX, version, payload);
  } catch {
    return address;
  }
}
/** Whether it is unlocked in this tab. */
export const kasetteWalletUnlocked = () => Boolean(session()?.getItem(UNLOCKED));

/** New recovery words: 12, or 24 for more security. */
export async function newWords(count: 12 | 24 = 12): Promise<string> {
  const k = await sdk();
  return k.Mnemonic.random(count).phrase;
}

/**
 * Warms the Kaspa SDK. Creating a passkey-only account asks for the device
 * passkey in the same user gesture as the click: the SDK must already be loaded
 * then, or the browser may refuse the gesture for taking too long.
 */
export async function prepareWalletCreation(): Promise<void> {
  await sdk();
}

/** Keeps the wallet of `words` (and its optional passphrase) in this browser, locked by `code`, and unlocks it. */
export async function saveWallet(words: string, code: string, passphrase = "", path = PATH): Promise<string> {
  if (code.length < 6) throw new Error("Ton code doit faire au moins 6 caractères.");
  const secret = packSecret(words, passphrase, path);
  let key;
  try {
    key = await keyFromWords(secret);
  } catch {
    throw new Error("Ces mots ne forment pas une phrase de secours valide.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(code, salt), new TextEncoder().encode(secret));
  local()?.setItem(STORE, JSON.stringify({ address: key.address, salt: b64(salt), iv: b64(iv), data: b64(data) } satisfies Stored));
  // A new or restored account: a fingerprint or "sans code" set up for the previous one no longer applies.
  local()?.removeItem(PASSKEY);
  local()?.removeItem(PASSKEY_ONLY);
  local()?.removeItem(NOCODE);
  session()?.setItem(UNLOCKED, key.priv);
  emit(key.address);
  return key.address;
}

/** Opens the wallet with its code (for this tab). */
export async function unlockWallet(code: string): Promise<string> {
  const s = read<Stored>(STORE, local());
  if (!s) throw new Error("Pas de wallet Kasette dans ce navigateur.");
  let words: string;
  try {
    words = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, await aesKey(code, unb64(s.salt)), unb64(s.data)));
  } catch {
    throw new Error(tr("err.wrongCode"));
  }
  const key = await keyFromWords(words);
  session()?.setItem(UNLOCKED, key.priv);
  emit(key.address);
  return key.address;
}

/** The recovery words, shown again to the owner (needs the code). The passphrase is not shown. */
export async function revealWords(code: string): Promise<string> {
  return unpackSecret(await revealSecret(code)).words;
}

/** Words and passphrase together, as stored. */
async function revealSecret(code: string): Promise<string> {
  const s = read<Stored>(STORE, local());
  if (!s) throw new Error("Pas de wallet Kasette dans ce navigateur.");
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, await aesKey(code, unb64(s.salt)), unb64(s.data)));
  } catch {
    throw new Error(tr("err.wrongCode"));
  }
}

export function lockWallet() {
  session()?.removeItem(UNLOCKED);
  emit(null);
}

/**
 * Re-encrypts the wallet's words with another code (the account stays the
 * same: nothing is sent anywhere, only the file in this browser changes).
 */
export async function changeCode(oldCode: string, newCode: string): Promise<void> {
  if (newCode.length < 6) throw new Error("Ton code doit faire au moins 6 caractères.");
  const stored = read<Stored>(STORE, local());
  if (!stored) throw new Error("Pas de wallet Kasette dans ce navigateur.");
  const words = await revealSecret(oldCode);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(newCode, salt), new TextEncoder().encode(words));
  local()?.setItem(STORE, JSON.stringify({ address: stored.address, salt: b64(salt), iv: b64(iv), data: b64(data) } satisfies Stored));
}

/** Opens the wallet window (create, restore or unlock), from the settings. */
/** Options of the window. noKastle: opened to stop Kastle's windows, so "use Kastle" would only go back to them.
 *  startAt "restore": open directly on the recovery words, to import the same
 *  account (Kastle) instead of creating a second identity. */
export type WalletDialogOptions = { noKastle?: boolean; startAt?: "restore" };
export async function openWalletDialog(opts: WalletDialogOptions = {}): Promise<boolean> {
  return askUnlock ? askUnlock(opts) : false;
}

/** Removes the wallet from this browser (the 12 words still open it anywhere). */
export function forgetWallet() {
  lockWallet();
  local()?.removeItem(STORE);
  local()?.removeItem(PASSKEY);
  local()?.removeItem(PASSKEY_ONLY);
  local()?.removeItem(NOCODE);
  void idb("delete").catch(() => {});
}

// ---------- "sans code" on this device ----------
//
// The words get a second copy sealed by a key the browser keeps itself
// (IndexedDB, not extractable: it can be used here but never read out).
// Anyone who can use this browser can open the account: for a personal device.

const NOCODE = "kasette.wallet.nocode";
type SealedByDevice = { iv: string; data: string };

function idb(op: "get" | "put" | "delete", value?: CryptoKey): Promise<CryptoKey | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("kasette-wallet", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("keys", op === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("keys");
      const req = op === "get" ? store.get("device") : op === "put" ? store.put(value, "device") : store.delete("device");
      req.onsuccess = () => resolve(op === "get" ? (req.result as CryptoKey | undefined) : undefined);
      req.onerror = () => reject(req.error);
    };
  });
}
async function deviceKey(create: boolean): Promise<CryptoKey | undefined> {
  const k = await idb("get");
  if (k || !create) return k;
  const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idb("put", fresh);
  return fresh;
}

/** Whether the account opens without a code in this browser. */
export const hasNoCodeUnlock = () => Boolean(read<SealedByDevice>(NOCODE, local())) && hasKasetteWallet();

/** Stops asking for the code on this device (needs it once, to read the words). */
export async function enableNoCodeUnlock(code: string): Promise<void> {
  const secret = await revealSecret(code);
  const key = (await deviceKey(true))!;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(secret));
  local()?.setItem(NOCODE, JSON.stringify({ iv: b64(iv), data: b64(data) } satisfies SealedByDevice));
}

/** Opens the account with the device's own key. */
export async function unlockWithoutCode(): Promise<string> {
  const s = read<SealedByDevice>(NOCODE, local());
  const key = await deviceKey(false);
  if (!s || !key) throw new Error(tr("err.openingWithoutACode"));
  const secret = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, key, unb64(s.data)));
  const k = await keyFromWords(secret);
  session()?.setItem(UNLOCKED, k.priv);
  emit(k.address);
  return k.address;
}

/** Asks for the code again on this device. */
export function disableNoCodeUnlock() {
  local()?.removeItem(NOCODE);
  void idb("delete").catch(() => {});
}

// ---------- fingerprint / face (passkey with the PRF extension) ----------
//
// The device's own lock (fingerprint, face, device PIN) yields a secret only
// this site gets (WebAuthn PRF). It seals a second copy of the words here;
// nothing leaves the device. The code stays the fallback.

const PASSKEY = "kasette.wallet.passkey";
const PASSKEY_ONLY = "kasette.wallet.passkeyOnly";
type SealedByPasskey = { id: string; input: string; iv: string; data: string };

/** Whether this browser can do it at all (the PRF support itself is only known once tried). */
export const passkeySupported = () => typeof window !== "undefined" && "PublicKeyCredential" in window && window.isSecureContext;
/** Whether fingerprint/face opening is set up for the account in this browser. */
export const hasPasskeyUnlock = () => Boolean(read<SealedByPasskey>(PASSKEY, local())) && hasKasetteWallet();

async function prfKey(prf: ArrayBuffer): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", prf, "AES-GCM", false, ["encrypt", "decrypt"]);
}
type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

/** Sets up fingerprint/face opening; needs the code once, to read the words. */
export async function enablePasskeyUnlock(code: string): Promise<void> {
  await sealWithLocalPasskey(await revealSecret(code));
}

/** Seals a copy of the secret with a fresh device passkey, and keeps it here. */
async function sealWithLocalPasskey(secret: string): Promise<void> {
  const seal = await buildLocalPasskeySeal(secret, kasetteWalletAddress() ?? "kasette");
  local()?.setItem(PASSKEY, JSON.stringify(seal));
}

/**
 * Creates the device passkey and seals the secret with its PRF, without writing
 * anything yet: creation can fail before an account exists and fall back safely.
 */
async function buildLocalPasskeySeal(secret: string, address: string): Promise<SealedByPasskey> {
  const input = crypto.getRandomValues(new Uint8Array(32));
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Kasette", id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `Kasette ${address.slice(-6)}`, displayName: "Compte Kasette" },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      extensions: { prf: { eval: { first: input } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error(tr("err.fingerprintCancelled"));
  const ext = cred.getClientExtensionResults() as PrfResults;
  if (!ext.prf?.enabled) throw new Error(tr("err.thisDeviceCanT"));
  // Some devices give the secret only on a later use: ask once more.
  const prf = ext.prf.results?.first ?? (await passkeyPrf(cred.rawId, input));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await prfKey(prf), new TextEncoder().encode(secret));
  return { id: b64(cred.rawId), input: b64(input), iv: b64(iv), data: b64(data) };
}

async function passkeyPrf(id: ArrayBuffer | Uint8Array, input: Uint8Array): Promise<ArrayBuffer> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: id as BufferSource }],
      userVerification: "required",
      extensions: { prf: { eval: { first: input } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = (got?.getClientExtensionResults() as PrfResults | undefined)?.prf?.results?.first;
  if (!first) throw new Error(tr("err.fingerprintNotRecognisedUse"));
  return first;
}

/** Opens the account with fingerprint/face. */
export async function unlockWithPasskey(): Promise<string> {
  const secret = await revealSecretWithPasskey();
  const key = await keyFromWords(secret);
  session()?.setItem(UNLOCKED, key.priv);
  emit(key.address);
  return key.address;
}

/** Decrypts the passkey-sealed copy; no code is needed. */
async function revealSecretWithPasskey(): Promise<string> {
  const s = read<SealedByPasskey>(PASSKEY, local());
  if (!s) throw new Error(tr("err.fingerprintIsnTEnabled"));
  const prf = await passkeyPrf(unb64(s.id), unb64(s.input));
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv) }, await prfKey(prf), unb64(s.data)));
  } catch {
    throw new Error(tr("err.fingerprintNotRecognisedUse"));
  }
}

/** Turns fingerprint/face opening off (the passkey itself stays in the device's list; it no longer opens anything). */
export function disablePasskeyUnlock() {
  local()?.removeItem(PASSKEY);
}

// ---------- the Kastle-like provider ----------

const handlers: ((address: string | null) => void)[] = [];
function emit(address: string | null) {
  for (const h of handlers) h(address);
}

/** Follows the wallet opening, locking or changing (the settings card listens). Returns the unsubscribe. */
export function onWalletChange(fn: (address: string | null) => void): () => void {
  handlers.push(fn);
  return () => {
    const i = handlers.indexOf(fn);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** Asks the user to unlock or create the wallet (the dialog, in the page). */
let askUnlock: ((opts?: WalletDialogOptions) => Promise<boolean>) | null = null;
export function onUnlockRequest(fn: (opts?: WalletDialogOptions) => Promise<boolean>) {
  // "Sans code" on this device: open silently, the window only if that fails.
  askUnlock = async (opts?: WalletDialogOptions) => {
    if (hasNoCodeUnlock()) {
      try {
        await unlockWithoutCode();
        return true;
      } catch {
        /* key gone (site data cleared): fall back to the window */
      }
    }
    return fn(opts);
  };
}

async function privateKey() {
  let key = session()?.getItem(UNLOCKED);
  if (!key && askUnlock && (await askUnlock())) key = session()?.getItem(UNLOCKED);
  if (!key) throw new KaspaError("USER_REJECTED", tr("err.kasetteAccountLocked"));
  const k = await sdk();
  return { k, priv: new k.PrivateKey(key) };
}

async function withRpc<T>(fn: (k: Sdk, rpc: InstanceType<Sdk["RpcClient"]>) => Promise<T>): Promise<T> {
  const k = await sdk();
  const rpc = new k.RpcClient({ resolver: new k.Resolver(), networkId: NETWORK });
  await rpc.connect();
  try {
    return await fn(k, rpc);
  } finally {
    await rpc.disconnect();
  }
}

const toBig = (v: string | number) => BigInt(Math.round(Number(v)));

export const kasetteProvider: KastleProvider = {
  async connect() {
    if (kasetteWalletUnlocked()) return true;
    return askUnlock ? askUnlock() : false;
  },
  async disconnect() {
    lockWallet();
  },
  async getAccount() {
    const key = session()?.getItem(UNLOCKED);
    if (!key) throw new KaspaError("NO_WALLET", tr("err.kasetteAccountLocked"));
    const k = await sdk();
    const priv = new k.PrivateKey(key);
    return { address: priv.toAddress(NETWORK).toString(), publicKey: priv.toPublicKey().toString() };
  },
  async getNetwork() {
    return NETWORK;
  },
  async switchNetwork() {
    return NETWORK;
  },
  async sendKaspa(toAddress, sompi, options) {
    const { priv } = await privateKey();
    return withRpc(async (k, rpc) => {
      const me = priv.toAddress(NETWORK).toString();
      const { entries } = await rpc.getUtxosByAddresses([me]);
      if (!entries.length) throw new Error("insufficient balance");
      const { transactions } = await k.createTransactions({
        entries,
        outputs: [{ address: toAddress, amount: BigInt(sompi) }],
        changeAddress: me,
        priorityFee: BigInt(options?.priorityFee ?? 0),
        networkId: NETWORK,
        ...(options?.payload && { payload: options.payload }),
      });
      let txId = "";
      for (const tx of transactions) {
        tx.sign([priv]);
        txId = await tx.submit(rpc);
      }
      clearApiCache();
      return txId;
    });
  },
  async buildTransaction(outputs, options) {
    const { priv } = await privateKey();
    return withRpc(async (k, rpc) => {
      const me = priv.toAddress(NETWORK).toString();
      const { entries } = await rpc.getUtxosByAddresses([me]);
      if (!entries.length) throw new Error("insufficient balance");
      const { transactions } = await k.createTransactions({
        entries,
        outputs: outputs.map((o) => ({ address: o.address, amount: toBig(o.amount) })),
        changeAddress: me,
        priorityFee: toBig(options?.priorityFee ?? 0),
        networkId: NETWORK,
        ...(options?.payload && { payload: options.payload }),
      });
      return {
        networkId: NETWORK,
        transactions: transactions.map((t) => ({
          id: t.id,
          txJson: t.serializeToSafeJSON(),
          feeAmount: String(t.feeAmount),
          changeAmount: String(t.changeAmount),
        })),
      };
    });
  },
  async signAndBroadcastTx(_networkId, txJson, scripts) {
    const { k, priv } = await privateKey();
    const tx = k.Transaction.deserializeFromSafeJSON(txJson);
    const owned = scripts?.map((s) => s.inputIndex) ?? tx.inputs.map((_, i) => i);
    for (const i of owned) {
      const sig = k.createInputSignature(tx, i, priv);
      // P2PK Schnorr: the 65-byte signature (with its sighash byte), pushed.
      // The SDK may already return it with its push opcode (66 bytes).
      tx.inputs[i]!.signatureScript = sig.length === 130 ? `41${sig}` : sig;
    }
    return withRpc(async (_k, rpc) => {
      const { transactionId } = await rpc.submitTransaction({ transaction: tx, allowOrphan: false });
      clearApiCache();
      return transactionId;
    });
  },
  async signMessage(message) {
    const { k, priv } = await privateKey();
    return k.signMessage({ message, privateKey: priv });
  },
  on(event: string, handler: (v: string | null) => void) {
    if (event === "kas:account_changed") handlers.push(handler);
    return undefined;
  },
} as KastleProvider;

// ---------- backup with a synced passkey (Google / Apple) ----------
//
// The account is sealed by a passkey that Google Password Manager or iCloud
// Keychain syncs to the person's other devices, and the sealed copy is kept by
// the Kasette nodes. On a new phone, the passkey alone brings the account back:
// no words to type. Neither Google, Apple, Kasette nor the nodes can open it.

const VAULT_SAVED = "kasette.vault.saved";
const VAULT_NODES = (process.env.NEXT_PUBLIC_KASETTE_GATEWAY_URL || "http://127.0.0.1:8787")
  .split(",")
  .map((u) => u.trim().replace(/\/+$/, ""))
  .filter(Boolean);
/** The same input for every vault passkey: the secret it yields still differs per passkey. */
const vaultInput = () => crypto.subtle.digest("SHA-256", new TextEncoder().encode("kasette-vault-v1"));
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256hex = async (data: ArrayBuffer | Uint8Array | string) =>
  hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : (data as BufferSource)));

/** Whether this account was backed up with a synced passkey from this device. */
export const hasVaultBackup = () => {
  const a = kasetteWalletAddress();
  try {
    return Boolean(a) && localStorage.getItem(VAULT_SAVED) === a;
  } catch {
    return false;
  }
};

async function vaultPrf(id?: BufferSource): Promise<{ prf: ArrayBuffer; rawId: ArrayBuffer }> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      ...(id ? { allowCredentials: [{ type: "public-key", id }] } : {}),
      userVerification: "required",
      extensions: { prf: { eval: { first: await vaultInput() } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = (got?.getClientExtensionResults() as PrfResults | undefined)?.prf?.results?.first;
  if (!got || !first) throw new Error(tr("err.yourPasskeyDidnT"));
  return { prf: first, rawId: got.rawId };
}

/** Seals the account with a new synced passkey and leaves the sealed copy on the nodes. Needs the code once. */
export async function backupWithSyncedPasskey(code: string): Promise<void> {
  await uploadVault(await revealSecret(code));
}

/** Same, for a passkey-only account: the local passkey gives the secret. */
export async function backupCurrentWalletWithPasskey(): Promise<void> {
  await uploadVault(await revealSecretWithPasskey());
}

/**
 * Deletes this account's sealed copy from the Kasette nodes. Needs the synced
 * passkey (to find the id) and the account's signature. The account itself,
 * its words and its local copy are untouched.
 */
export async function deleteVaultBackup(): Promise<void> {
  const { rawId } = await vaultPrf();
  const id = await sha256hex(rawId);
  const message = `kasette:vault:delete:1:${id}:${Date.now()}`;
  const [{ publicKey }, signature] = await Promise.all([kasetteProvider.getAccount(), kasetteProvider.signMessage(message)]);
  const body = JSON.stringify({ id, message, signature, publicKey });
  const results = await Promise.all(
    VAULT_NODES.map((n) =>
      fetch(`${n}/vault`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body })
        .then((r) => r.ok)
        .catch(() => false),
    ),
  );
  const deleted = results.filter(Boolean).length;
  if (deleted === 0 || deleted < results.length) {
    throw new Error(tr("err.couldnTDeleteNot"));
  }
  try {
    localStorage.removeItem(VAULT_SAVED);
  } catch {
    /* private mode */
  }
}

/** Seals the secret with a new synced passkey and leaves the copy on the nodes. */
async function uploadVault(secret: string): Promise<void> {
  const address = kasetteWalletAddress() ?? "";
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Kasette", id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `Kasette ${address.slice(-6)}`, displayName: "Compte Kasette" },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      // A passkey the platform keeps and syncs (Google Password Manager, iCloud Keychain).
      authenticatorSelection: { userVerification: "required", residentKey: "required", requireResidentKey: true },
      extensions: { prf: { eval: { first: await vaultInput() } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error(tr("err.backupCancelled"));
  const ext = cred.getClientExtensionResults() as PrfResults;
  if (!ext.prf?.enabled) throw new Error(tr("err.thisDeviceDoesnT"));
  const prf = ext.prf.results?.first ?? (await vaultPrf(cred.rawId)).prf;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await prfKey(prf), new TextEncoder().encode(secret));
  const blob = JSON.stringify({ v: 1, iv: b64(iv), data: b64(data) });
  const id = await sha256hex(cred.rawId);
  const message = `kasette:vault:1:${id}:${await sha256hex(blob)}:${Date.now()}`;
  const [{ publicKey }, signature] = await Promise.all([kasetteProvider.getAccount(), kasetteProvider.signMessage(message)]);
  const body = JSON.stringify({ id, blob, message, signature, publicKey });
  const sent = await Promise.all(
    VAULT_NODES.map((n) =>
      fetch(`${n}/vault`, { method: "POST", headers: { "Content-Type": "application/json" }, body })
        .then((r) => r.ok)
        .catch(() => false),
    ),
  );
  if (!sent.some(Boolean)) throw new Error(tr("err.theKasetteNodesAre"));
  try {
    localStorage.setItem(VAULT_SAVED, address);
  } catch {
    /* private mode */
  }
}

/** Brings the account back on a new device with the synced passkey; keeps it here under a new code. */
export async function restoreFromSyncedPasskey(code: string): Promise<string> {
  if (code.length < 6) throw new Error("Ton code doit faire au moins 6 caractères.");
  return restoreFromVault(code);
}

/** Restores a passkey-only account on a new device: no code is asked for. */
export async function restoreFromSyncedPasskeyWithoutCode(): Promise<string> {
  return restoreFromVault(null);
}

async function restoreFromVault(code: string | null): Promise<string> {
  const { prf, rawId } = await vaultPrf();
  const id = await sha256hex(rawId);
  let blob: string | null = null;
  for (const n of VAULT_NODES) {
    const r = await fetch(`${n}/vault?id=${id}`).catch(() => null);
    if (r?.ok) {
      blob = ((await r.json()) as { blob?: string }).blob ?? null;
      if (blob) break;
    }
  }
  if (!blob) throw new Error(tr("err.noBackupForThis"));
  const { iv, data } = JSON.parse(blob) as { iv: string; data: string };
  let secret: string;
  try {
    secret = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await prfKey(prf), unb64(data)));
  } catch {
    throw new Error(tr("err.thisPasskeyDoesnT"));
  }
  const { words, passphrase, path } = unpackSecret(secret);
  // Passkey-only: seal the local passkey before writing anything. If this device
  // cannot do it, nothing is saved and the caller can ask for a code instead.
  const seal = code ? null : await buildLocalPasskeySeal(secret, (await keyFromWords(secret)).address);
  const address = await saveWallet(words, code ?? randomCode(), passphrase, path);
  if (seal) {
    local()?.setItem(PASSKEY, JSON.stringify(seal));
    local()?.setItem(PASSKEY_ONLY, address);
  }
  try {
    localStorage.setItem(VAULT_SAVED, address);
  } catch {
    /* private mode */
  }
  return address;
}

// ---------- passkey-only accounts: no user code at all ----------
//
// The wallet is saved encrypted with a random code that is never shown, and the
// words are sealed by the device passkey. Nothing opens the account except that
// passkey (local copy or synced backup) or the recovery words exported by its
// owner. In free access the account holds no money: losing every copy loses the
// comments and history, not funds. Before the first euro, a recovery check is
// required.

/** A code nobody types and nobody keeps: it only encrypts the local copy. */
function randomCode(): string {
  return b64(crypto.getRandomValues(new Uint8Array(32)));
}

/** Whether the account in this browser was created with a passkey and no user code. */
export function hasPasskeyOnlyWallet(): boolean {
  try {
    const address = kasetteWalletAddress();
    return Boolean(address) && local()?.getItem(PASSKEY_ONLY) === address;
  } catch {
    return false;
  }
}

/**
 * Creates an account with the device passkey as the only local way in.
 * Throws before writing anything if the device cannot seal the secret, so the
 * caller can fall back to the code flow without leaving an unreachable wallet.
 */
export async function createWalletWithPasskey(): Promise<string> {
  const words = await newWords(12);
  const secret = packSecret(words);
  const { address } = await keyFromWords(secret);
  const seal = await buildLocalPasskeySeal(secret, address);
  await saveWallet(words, randomCode());
  local()?.setItem(PASSKEY, JSON.stringify(seal));
  local()?.setItem(PASSKEY_ONLY, address);
  return address;
}

/** Shows the recovery words of a passkey-only account, after the passkey answers. */
export async function revealWordsWithPasskey(): Promise<string> {
  return unpackSecret(await revealSecretWithPasskey()).words;
}

/**
 * Adds a local code to a passkey-only account. The words are re-encrypted with
 * that code, so showing them later requires it, and the passkey copy is
 * refreshed: the account then opens with the passkey or the code.
 */
export async function setCodeForPasskeyWallet(code: string): Promise<void> {
  if (code.length < 8) throw new Error("Ton code doit faire au moins 8 caractères.");
  const secret = await revealSecretWithPasskey();
  const { words, passphrase, path } = unpackSecret(secret);
  const { address } = await keyFromWords(secret);
  const seal = await buildLocalPasskeySeal(secret, address);
  await saveWallet(words, code, passphrase, path);
  local()?.setItem(PASSKEY, JSON.stringify(seal));
  // saveWallet has cleared PASSKEY_ONLY: the account now has a code too.
}
