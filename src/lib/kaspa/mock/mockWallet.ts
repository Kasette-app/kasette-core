/**
 * Simulated wallet: a random testnet address with a fake balance. Payments go
 * through the same steps as a real wallet (sign → broadcast → confirmations),
 * with realistic delays at 10 blocks per second.
 */
import {
  BLOCKS_PER_SECOND,
  CONFIRMATIONS_REQUIRED,
  MOCK_FAUCET_KAS,
  MOCK_WALLET_START_KAS,
  NETWORK,
} from "@/config/constants";
import type { PaymentRequest, WalletProvider } from "../providers";
import { KaspaError, type TxReceipt, type WalletInfo } from "../types";
import { mockDaaScore, now } from "./clock";
import { readLedger, updateLedger } from "./ledger";
import { randomTestnetAddress, randomTxId, readJson, removeKey, sleep, writeJson } from "./storage";
import { tr } from "@/lib/i18n";

const KEY = "kasette.mock.wallet";
type StoredWallet = { address: string };

/**
 * Set to true from the browser console (`window.__kasetteRejectNext = true`)
 * to simulate the user refusing to sign the next payment.
 */
declare global {
  interface Window {
    __kasetteRejectNext?: boolean;
  }
}

function info(address: string): WalletInfo {
  return {
    address,
    balanceKas: readLedger().balances[address] ?? 0,
    network: NETWORK,
    label: tr("err.simulatedWallet"),
  };
}

export const mockWallet: WalletProvider = {
  kind: "mock",

  async getInfo() {
    const stored = readJson<StoredWallet | null>(KEY, null);
    return stored ? info(stored.address) : null;
  },

  async connect() {
    await sleep(500);
    let stored = readJson<StoredWallet | null>(KEY, null);
    if (!stored) {
      // Reuse the last address so history survives a disconnect/reconnect.
      const previous = readJson<string | null>(`${KEY}.last`, null);
      stored = { address: previous ?? randomTestnetAddress() };
      writeJson(KEY, stored);
      writeJson(`${KEY}.last`, stored.address);
      if (!previous) {
        updateLedger((l) => {
          l.balances[stored!.address] = MOCK_WALLET_START_KAS;
        });
      }
    }
    return info(stored.address);
  },

  async disconnect() {
    removeKey(KEY);
  },

  async faucet() {
    const stored = readJson<StoredWallet | null>(KEY, null);
    if (!stored) throw new KaspaError("NO_WALLET", tr("err.noWalletConnected"));
    await sleep(700);
    updateLedger((l) => {
      l.balances[stored.address] = (l.balances[stored.address] ?? 0) + MOCK_FAUCET_KAS;
    });
    return info(stored.address);
  },

  async pay(request: PaymentRequest, onStep) {
    const stored = readJson<StoredWallet | null>(KEY, null);
    if (!stored) throw new KaspaError("NO_WALLET", tr("err.connectAWalletTo"));
    const from = stored.address;

    onStep({ step: "signing" });
    await sleep(1100);
    if (window.__kasetteRejectNext) {
      window.__kasetteRejectNext = false;
      throw new KaspaError("USER_REJECTED", tr("err.signatureRefusedInThe"));
    }
    const balance = readLedger().balances[from] ?? 0;
    if (balance < request.amountKas) {
      throw new KaspaError(
        "INSUFFICIENT_FUNDS",
        `Solde insuffisant : ${balance} KAS disponibles, ${request.amountKas} KAS requis.`,
      );
    }

    const txId = randomTxId();
    onStep({ step: "broadcasting", txId });
    await sleep(600);

    for (let c = 1; c <= CONFIRMATIONS_REQUIRED; c++) {
      await sleep(1000 / BLOCKS_PER_SECOND + 40);
      onStep({ step: "confirming", txId, confirmations: c, required: CONFIRMATIONS_REQUIRED });
    }

    const createdAt = now();
    const receipt: TxReceipt = {
      txId,
      action: request.action,
      tier: request.tier,
      amountKas: request.amountKas,
      from,
      to: request.to,
      createdAt,
      daaScore: mockDaaScore(createdAt),
      confirmations: CONFIRMATIONS_REQUIRED,
      status: "confirmed",
    };
    updateLedger((l) => {
      l.balances[from] = (l.balances[from] ?? 0) - request.amountKas;
      l.payments.unshift(receipt);
    });
    return receipt;
  },
};
