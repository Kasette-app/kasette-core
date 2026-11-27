"use client";

/**
 * Session: connected wallet, AccessPass and payment history. The source of
 * truth is the Kaspa layer (mock ledger today, covenant + indexer tomorrow);
 * this store is a cache refreshed after each operation.
 */
import { KASTLE_STORE_URL, getKastle } from "@/lib/kaspa/testnet/kastle";
import { toast } from "./toastStore";
import { create } from "zustand";
import { SUBSCRIPTION_COVENANT_ADDRESS, TIERS } from "@/config/constants";
import { passStatus } from "@/lib/access/entitlement";
import {
  type AccessPassState,
  KASPA_MODE,
  kaspa,
  KaspaError,
  type PaymentStep,
  type Tier,
  type TxReceipt,
  type WalletInfo,
} from "@/lib/kaspa";
import { now } from "@/lib/kaspa/mock/clock";
import { currentStatement } from "@/lib/listeningStatement";
import { community } from "@/lib/community/service";
import { useCommunityVersion } from "./communityUiStore";
import { useListening } from "./listeningStore";
import { tr } from "@/lib/i18n";

/**
 * The local community profile follows the wallet in use: another wallet does
 * not see it, and disconnecting closes it (its data stays for the same wallet).
 */
function syncProfile(address: string | null) {
  if (community.setWallet(address)) useCommunityVersion.getState().bump();
}

type SessionState = {
  /** False until the first read of wallet + pass. */
  ready: boolean;
  wallet: WalletInfo | null;
  pass: AccessPassState | null;
  payments: TxReceipt[];
  connecting: boolean;

  init: () => Promise<void>;
  refresh: () => Promise<void>;
  connect: () => Promise<WalletInfo>;
  disconnect: () => Promise<void>;
  faucet: () => Promise<void>;
  /** Pays for `tier` and mints or renews the AccessPass. */
  purchase: (tier: Tier, onStep: (step: PaymentStep) => void) => Promise<AccessPassState>;
  revoke: () => Promise<void>;
  /** Returns the deposit of an expired pass; resolves to the transaction id. */
  closePass: () => Promise<string>;
};

/** The last pass read on chain, kept in this browser for offline listening. */
const LAST_PASS = "kasette.lastPass";
function remember(pass: AccessPassState | null) {
  try {
    if (pass) localStorage.setItem(LAST_PASS, JSON.stringify(pass));
    else localStorage.removeItem(LAST_PASS);
  } catch {}
}
/**
 * The account shown last time, so a refresh shows it at once instead of
 * flashing "Se connecter" while the wallet answers (checked right after).
 */
const LAST_WALLET = "kasette.session.lastWallet";
function rememberWallet(w: WalletInfo | null) {
  try {
    if (w) localStorage.setItem(LAST_WALLET, JSON.stringify(w));
    else localStorage.removeItem(LAST_WALLET);
  } catch {}
}
function lastWallet(): { wallet: WalletInfo; pass: AccessPassState | null } | null {
  try {
    const wallet = JSON.parse(localStorage.getItem(LAST_WALLET) ?? "null") as WalletInfo | null;
    if (!wallet?.address) return null;
    const p = JSON.parse(localStorage.getItem(LAST_PASS) ?? "null") as AccessPassState | null;
    return { wallet, pass: p && p.expiresAt > Date.now() ? p : null };
  } catch {
    return null;
  }
}
function recall(): AccessPassState | null {
  try {
    const p = JSON.parse(localStorage.getItem(LAST_PASS) ?? "null") as AccessPassState | null;
    return p && p.expiresAt > Date.now() && typeof navigator !== "undefined" && !navigator.onLine ? p : null;
  } catch {
    return null;
  }
}

export const useSession = create<SessionState>()((set, get) => ({
  ready: false,
  wallet: null,
  pass: null,
  payments: [],
  connecting: false,

  init: async () => {
    // Account or network changed in the wallet extension: read it again.
    kaspa.wallet.onChange?.(() => void get().refresh());
    // Shown at once: the account of last time, while the wallet answers.
    const last = lastWallet();
    if (last) set({ wallet: last.wallet, pass: last.pass, ready: true });
    try {
      await get().refresh();
      // The wallet can take a moment to come back after a refresh: one more
      // look before showing the account as disconnected.
      if (last && !get().wallet) {
        set({ wallet: last.wallet, pass: last.pass });
        await new Promise((r) => setTimeout(r, 1500));
        await get().refresh();
      }
    } finally {
      set({ ready: true });
    }
  },

  refresh: async () => {
    try {
      const wallet = await kaspa.wallet.getInfo();
      if (!wallet) {
        syncProfile(null);
        rememberWallet(null);
        set({ wallet: null, pass: null, payments: [] });
        return;
      }
      // The wallet and its profile are known before any chain read: a slow or
      // failing pass lookup must not leave the account looking disconnected,
      // nor hide the profile that belongs to it.
      syncProfile(wallet.address);
      rememberWallet(wallet);
      set({ wallet });
      const [pass, payments] = await Promise.all([
        kaspa.accessPass.getState(wallet.address),
        kaspa.indexer.getPayments(wallet.address),
      ]);
      set({ pass, payments });
      remember(pass);
    } catch (e) {
      // Offline: the last known pass, while it runs, so tracks kept offline play in full.
      const last = recall();
      if (last) set({ pass: last });
      else throw e;
    }
  },

  connect: async () => {
    // No wallet at all (should not happen: the Kasette wallet is always offered).
    if (KASPA_MODE === "testnet" && !getKastle()) {
      const phone = typeof navigator !== "undefined" && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
      toast(
        phone
          ? { kind: "info", title: tr("last.signInFromA"), body: tr("last.kasetteConnectsWithKastle") }
          : {
              kind: "info",
              title: tr("last.youNeedKastle"),
              body: tr("last.kastleIsTheWallet"),
              action: { label: tr("last.installKastle"), href: KASTLE_STORE_URL },
            },
      );
      throw Object.assign(new KaspaError("NO_WALLET", tr("last.kastleIsnTInstalled")), { shown: true });
    }
    set({ connecting: true });
    try {
      const wallet = await kaspa.wallet.connect();
      set({ wallet });
      await get().refresh();
      return wallet;
    } catch (e) {
      // Closing the window is a choice, not an error: callers show nothing for it.
      if (e instanceof KaspaError && e.code === "USER_REJECTED") Object.assign(e, { shown: true });
      throw e;
    } finally {
      set({ connecting: false });
    }
  },

  disconnect: async () => {
    await kaspa.wallet.disconnect();
    rememberWallet(null);
    syncProfile(null);
    set({ wallet: null, pass: null, payments: [] });
  },

  faucet: async () => {
    if (!kaspa.wallet.faucet) throw new KaspaError("NOT_IMPLEMENTED", tr("last.noFaucetOnThis"));
    const wallet = await kaspa.wallet.faucet();
    set({ wallet });
  },

  purchase: async (tier, onStep) => {
    const wallet = get().wallet ?? (await get().connect());
    const current = get().pass;
    const status = passStatus(current, now());
    const action = current && status !== "REVOKED" ? "RENEW" : "MINT";

    // The period being renewed reports its listening in the same transaction: nothing to forget.
    const statement = current ? currentStatement(useListening.getState().log, current, now()) : undefined;
    const receipt = await kaspa.wallet.pay(
      { to: SUBSCRIPTION_COVENANT_ADDRESS, amountKas: TIERS[tier].priceKas, action, tier, ...(statement && { statement }) },
      onStep,
    );
    onStep({ step: "minting", txId: receipt.txId });
    const pass =
      action === "RENEW"
        ? await kaspa.accessPass.renew(wallet.address, tier, receipt)
        : await kaspa.accessPass.mint(wallet.address, tier, receipt);
    onStep({ step: "done", receipt, pass });
    await get().refresh();
    return pass;
  },

  closePass: async () => {
    const wallet = get().wallet;
    if (!wallet || !kaspa.accessPass.close) throw new KaspaError("NOT_IMPLEMENTED", tr("last.closingIsnTAvailable"));
    const txId = await kaspa.accessPass.close(wallet.address);
    // The API indexes the spend a few seconds later: read the pass again until it is gone.
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      await get().refresh();
      if (!get().pass?.closable) break;
    }
    return txId;
  },

  revoke: async () => {
    const wallet = get().wallet;
    if (!wallet) return;
    const pass = await kaspa.accessPass.revoke(wallet.address);
    set({ pass });
  },
}));
