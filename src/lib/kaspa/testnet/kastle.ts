/**
 * Kastle browser wallet (window.kastle), testnet-10 only. Same approach as
 * Huntited (src/lib/wallet.ts there): the network is forced to testnet-10,
 * account and network are read back together after connecting, and the
 * session drops when the extension switches to another network.
 *
 * Kasette never sees a private key or a recovery phrase: Kastle asks the user
 * for every connection and every transaction in its own window.
 */
import { hasKasetteWallet, kasetteProvider, kasetteWalletUnlocked } from "./kasetteWallet";
import { estimateFeeSompi, recordSpend } from "@/lib/kaspa/spendLog";
import { noteKastleSignature } from "@/store/signatureNudgeStore";
import { NETWORK } from "@/config/constants";
import { toast } from "@/store/toastStore";
import { KaspaError } from "../types";
import { ADDRESS_PREFIX } from "../address";

/** Subset of the window.kastle API used here. */
export interface KastleProvider {
  connect(): Promise<boolean>;
  disconnect(): Promise<void>;
  getAccount(): Promise<{ address: string; publicKey: string }>;
  getNetwork(): Promise<string>;
  switchNetwork(networkId: "mainnet" | "testnet-10"): Promise<string>;
  /** Sends sompi, with an optional hex payload; returns the transaction id. */
  sendKaspa(toAddress: string, sompi: number, options?: { priorityFee?: number; payload?: string }): Promise<string>;
  /** Funds `outputs` from the account's UTXOs (change appended last); unsigned safe-JSON transactions. */
  buildTransaction(
    outputs: { address: string; amount: string }[],
    options?: { priorityFee?: string; payload?: string },
  ): Promise<{ networkId: string; transactions: { id: string; txJson: string; feeAmount: string; changeAmount: string }[] }>;
  /** Signs the listed inputs (all of the account's when `scripts` is omitted) and broadcasts; returns the transaction id. */
  signAndBroadcastTx(networkId: "mainnet" | "testnet-10", txJson: string, scripts?: { inputIndex: number }[]): Promise<string>;
  /** Signs a text message with the account's key (Kaspa message signing); returns the signature, hex. */
  signMessage(message: string): Promise<string>;
  on(event: "kas:account_changed", handler: (address: string | null) => void): unknown;
  on(event: "kas:network_changed", handler: (network: string) => void): unknown;
}

export const KASTLE_INSTALL_URL = "https://kastle.cc";
/** Kastle on the Chrome Web Store (Chrome, Brave, Edge). */
export const KASTLE_STORE_URL = "https://chromewebstore.google.com/detail/kastle/oambclflhjfppdmkghokjmpppmaebego";

/** The Kastle extension itself, if installed. */
export function getKastleExtension(): KastleProvider | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { kastle?: KastleProvider }).kastle;
}

/** The wallet in use: the Kastle extension, or else the Kasette wallet (phones, no extension). */
/**
 * Set once the user asks for it (Préférences): the site then uses its own
 * wallet even when the Kastle extension is installed. Restoring the same 12
 * words gives the same account, opened by a code instead of a window for
 * every signature.
 */
const PREFER_BUILTIN = "kasette.wallet.prefer-builtin";

/** Whether the Kasette wallet is the one to use, even when Kastle is installed. */
export function prefersBuiltinWallet(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(PREFER_BUILTIN) === "on" && hasKasetteWallet();
  } catch {
    return false;
  }
}

export function setPreferBuiltinWallet(on: boolean): void {
  try {
    if (on) localStorage.setItem(PREFER_BUILTIN, "on");
    else localStorage.removeItem(PREFER_BUILTIN);
  } catch {
    // A browser that refuses storage keeps the extension, as before.
  }
}

export function getKastle(): KastleProvider | undefined {
  if (typeof window === "undefined") return undefined;
  if (prefersBuiltinWallet()) return kasetteProvider;
  return getKastleExtension() ?? kasetteProvider;
}

/** Whether the Kasette wallet (not the extension) is the one in use. */
export const usingKasetteWallet = () => typeof window !== "undefined" && (prefersBuiltinWallet() || !getKastleExtension());

export function requireKastle(): KastleProvider {
  const kastle = getKastle();
  if (!kastle) {
    throw new KaspaError("NO_WALLET", "Aucun wallet dans ce navigateur.");
  }
  // The Kasette wallet asks nothing in another window.
  if (kastle === kasetteProvider) return withSpendLog(kastle);
  // Kastle sometimes opens no window: after a few seconds, say where to look.
  return new Proxy(kastle, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      if (!SIGNING.has(String(prop))) return value.bind(target);
      return (...args: unknown[]) => {
        // Five windows in fifteen minutes: suggest the on-device wallet.
        if (prop !== "connect") noteKastleSignature();
        const hint = setTimeout(() => {
          toast({ kind: "info", title: "Kastle attend ta signature", body: "Si aucune fenêtre ne s'est ouverte, clique sur l'icône de l'extension Kastle dans ton navigateur." });
        }, KASTLE_HINT_MS);
        const call = Promise.resolve(value.apply(target, args)).finally(() => clearTimeout(hint));
        if (prop === "sendKaspa") return call.then((txId) => (logSpend(args, String(txId)), txId));
        return call;
      };
    },
  });
}

/** Records what a send costs, once the wallet has accepted it. */
function logSpend(args: unknown[], txId: string): void {
  const [to, sompi, options] = args as [string, number, { payload?: string }?];
  const payload = options?.payload;
  // Kastle sends a self-send for payload actions: the amount comes back, only the fee is spent.
  recordSpend({ to, sompi: Number(sompi), payload, txId, feeSompi: estimateFeeSompi(payload ?? "") });
}

/** The built-in wallet, with each send written to the spending journal. */
function withSpendLog(provider: KastleProvider): KastleProvider {
  return new Proxy(provider, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      if (prop !== "sendKaspa") return value.bind(target);
      return (...args: unknown[]) =>
        Promise.resolve(value.apply(target, args)).then((txId: string) => {
          logSpend(args, txId);
          return txId;
        });
    },
  });
}

/** Calls that wait for the user's approval in Kastle. */
const SIGNING = new Set(["sendKaspa", "signAndBroadcastTx", "signTx", "signMessage", "connect"]);
const KASTLE_HINT_MS = 8_000;

/** Connects, forces testnet-10 and returns the account address. Never leaves a half-connected state. */
export async function connectKastle(): Promise<string> {
  const kastle = requireKastle();
  let connected = false;
  try {
    connected = await kastle.connect();
  } catch {
    connected = false;
  }
  if (!connected) throw new KaspaError("USER_REJECTED", "Connexion annulée.");

  try {
    if ((await kastle.getNetwork()) !== NETWORK) await kastle.switchNetwork(NETWORK);
  } catch {
    throw new KaspaError("NETWORK", `Passe Kastle sur ${NETWORK} : Kasette n'utilise que ce réseau.`);
  }

  // Final read: network and account must be valid together.
  const [network, account] = await Promise.all([kastle.getNetwork(), kastle.getAccount()]);
  if (network !== NETWORK) throw new KaspaError("NETWORK", `Passe Kastle sur ${NETWORK} : Kasette n'utilise que ce réseau.`);
  if (!account.address?.startsWith(`${ADDRESS_PREFIX}:`)) throw new KaspaError("NO_WALLET", `Aucun compte ${NETWORK} dans Kastle.`);
  return account.address;
}

/**
 * Account of an already authorised session, or null (no prompt). Null too
 * when Kastle is not on testnet-10.
 */
export async function currentKastleAccount(): Promise<string | null> {
  // On a fresh page load the extension may inject window.kastle after our first read.
  for (let i = 0; i < 20 && !getKastleExtension() && !kasetteWalletUnlocked() && typeof window !== "undefined"; i++) await new Promise((r) => setTimeout(r, 100));
  const kastle = getKastle();
  if (!kastle) return null;
  try {
    const [network, account] = await Promise.all([kastle.getNetwork(), kastle.getAccount()]);
    return network === NETWORK && account.address?.startsWith(`${ADDRESS_PREFIX}:`) ? account.address : null;
  } catch {
    return null;
  }
}


/**
 * Readable reason for a failed Kastle send (messages read in Kastle's code,
 * as in Huntited). Unknown: Kastle's own text, shortened.
 */
export function kastleSendError(e: unknown): KaspaError {
  const raw =
    e instanceof Error
      ? e.message
      : typeof e === "string"
        ? e
        : typeof (e as { message?: unknown } | null)?.message === "string"
          ? (e as { message: string }).message
          : "";
  if (/no utxos|insufficient|not enough|balance/i.test(raw)) return new KaspaError("INSUFFICIENT_FUNDS", "Solde insuffisant : demande des KAS de test au faucet.");
  if (/host not connected|not initialized/i.test(raw)) return new KaspaError("NO_WALLET", "Kastle s'est déconnecté : reconnecte ton compte.");
  if (/batch/i.test(raw)) return new KaspaError("NETWORK", "Trop de petites sommes dans le wallet : regroupe-les dans Kastle, puis réessaie.");
  if (/rejected transaction|not standard|under the required/i.test(raw)) return new KaspaError("NETWORK", `Transaction refusée par le réseau : ${raw.replace(/^.*?Rejected transaction \w+: /i, "").slice(0, 160)}`);
  if (/reject|denied|cancel|refus|closed|user/i.test(raw) || raw === "") return new KaspaError("USER_REJECTED", "Transaction refusée dans Kastle.");
  return new KaspaError("NETWORK", `Envoi impossible : ${raw.slice(0, 160)}`);
}
