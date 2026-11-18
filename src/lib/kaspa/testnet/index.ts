/**
 * Kaspa testnet-10 providers (NEXT_PUBLIC_KASPA_MODE=testnet).
 *
 *   - wallet (phases 1 and 2): the Kastle browser extension (./kastle.ts) for
 *     the address and the payment; balance and confirmations from the public
 *     testnet REST API (./chain.ts).
 *   - indexer: subscription payments read back from the chain through the
 *     same API, and the network tip.
 *   - accessPass (phase 3): the AccessPass covenant (./pass.ts). A payment
 *     mints or renews the pass in the same transaction; the pass is read back
 *     from the chain. Passes paid before the covenant (payload kasette:1) are
 *     still derived from their payments. Revocation stays off-chain.
 */
import { usingKasetteWallet } from "./kastle";
import { CONFIRMATIONS_REQUIRED, NETWORK, SUBSCRIPTION_COVENANT_ADDRESS, TIERS } from "@/config/constants";
import type { AccessPassProvider, KaspaIndexer, KaspaProviders, WalletProvider } from "../providers";
import { type AccessPassState, KaspaError, sompiToKas, type TxReceipt, type WalletInfo } from "../types";
import { api, clearApiCache, getPayments, getTipScore, getTx, passFromPayments, rememberPending } from "./chain";
import { connectKastle, currentKastleAccount, getKastle } from "./kastle";
import { listRequests, sendRequest } from "./requests";
import { COUNCIL, REVIEWER_ADDRESS, decideReview, listReviews, contestClaim, depositBond, refundBond, reportComment, reportProfile, reportRights, requestReview, voteClaim, appealCase, applyToCommittee, voteMember, voteSplit } from "./reviews";
import { editRelease, listReleases, registerRelease } from "./releases";
import { listRefunds, payRefund, requestRefund } from "./refunds";
import { trialOf } from "@/lib/access/trial";
import { COMMENTS_ADDRESS, hideComment, listComments, postComment } from "./comments";
import { TREASURY_ADDRESS, listStatements, payOut, publishRoot, sendStatement } from "./statements";
import { PASS_DEPOSIT_SOMPI, canClose, closePass, daaToMs, findPass, getVirtualDaa, mintPass, renewPass } from "./pass";
import { isAddress } from "../address";

/** Set while the user wants to stay connected (a UI memory, never a proof of identity). */
const CONNECTED_KEY = "kasette.kastle.connected";
const remember = (on: boolean) => {
  try {
    if (on) localStorage.setItem(CONNECTED_KEY, "1");
    else localStorage.removeItem(CONNECTED_KEY);
  } catch {}
};
const remembered = () => {
  try {
    return localStorage.getItem(CONNECTED_KEY) === "1";
  } catch {
    return false;
  }
};

/** Where testnet payments go (see SUBSCRIPTION_COVENANT_ADDRESS). */
function payAddress(): string {
  const to = SUBSCRIPTION_COVENANT_ADDRESS;
  if (!isAddress(to)) {
    throw new KaspaError("NOT_IMPLEMENTED", "Adresse de paiement Kasette non configurée (NEXT_PUBLIC_KASETTE_PAY_ADDRESS).");
  }
  return to;
}

async function info(address: string): Promise<WalletInfo> {
  const { balance } = await api<{ balance: number }>(`/addresses/${encodeURIComponent(address)}/balance`);
  return { address, balanceKas: sompiToKas(BigInt(balance)), network: NETWORK, label: usingKasetteWallet() ? "Wallet Kasette" : "Kastle" };
}

/**
 * Follows changes made in the extension: another account, or another network
 * (then getInfo returns null: disconnected). Bound once, at start-up or at the
 * first connection when the extension was injected after the page loaded.
 */
let onWalletChange: (() => void) | undefined;
let kastleBound = false;
function bindKastle() {
  const kastle = getKastle();
  if (kastleBound || !kastle) return;
  kastleBound = true;
  kastle.on("kas:account_changed", () => onWalletChange?.());
  kastle.on("kas:network_changed", () => onWalletChange?.());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Longest wait for acceptance and confirmations (10 blocks take ~1 s at 10 BPS). */
const CONFIRM_TIMEOUT_MS = 120_000;

const wallet: WalletProvider = {
  kind: "testnet",

  async getInfo() {
    if (!remembered()) return null;
    const address = await currentKastleAccount();
    // On a fresh page the extension often arrives after start-up, when the
    // account-change listener could not be bound: bind it now, or switching
    // account in Kastle would go unnoticed until a manual reconnection.
    bindKastle();
    if (!address) return null;
    return info(address);
  },

  async connect() {
    const address = await connectKastle();
    bindKastle();
    remember(true);
    return info(address);
  },

  async disconnect() {
    remember(false);
    await getKastle()
      ?.disconnect()
      .catch(() => undefined);
  },

  onChange(callback) {
    onWalletChange = callback;
    bindKastle();
  },

  /**
   * One transaction pays the tier price to the Kasette address and mints the
   * AccessPass covenant, or renews the pass the listener already holds on
   * chain; Kastle asks the user to approve. Then the transaction is followed
   * until it is accepted and confirmed.
   */
  async pay(request, onStep) {
    const to = payAddress();
    const from = await currentKastleAccount();
    if (!from) throw new KaspaError("NO_WALLET", "Reconnecte Kastle sur testnet-10.");
    if (request.amountKas + sompiToKas(BigInt(PASS_DEPOSIT_SOMPI)) > (await info(from)).balanceKas) {
      throw new KaspaError("INSUFFICIENT_FUNDS", "Solde insuffisant : demande des KAS de test au faucet.");
    }

    onStep({ step: "signing" });
    const current = await findPass(from, to);
    const { txId } = current
      ? await renewPass(to, current, request.tier, request.statement)
      : await mintPass(from, to, request.tier, request.statement);
    const action = current ? "RENEW" : "MINT";
    rememberPending({
      txId,
      action,
      tier: request.tier,
      amountKas: request.amountKas,
      from,
      to,
      createdAt: Date.now(),
      daaScore: 0,
      confirmations: 0,
      status: "pending",
      covenant: true,
    });
    onStep({ step: "broadcasting", txId });

    const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
    for (;;) {
      const tx = await getTx(txId).catch(() => null);
      const accepted = tx?.is_accepted && tx.accepting_block_blue_score ? tx : null;
      const confirmations = accepted ? Math.max(0, (await getTipScore().catch(() => 0)) - accepted.accepting_block_blue_score! + 1) : 0;
      onStep({ step: "confirming", txId, confirmations: Math.min(confirmations, CONFIRMATIONS_REQUIRED), required: CONFIRMATIONS_REQUIRED });

      if (accepted && confirmations >= CONFIRMATIONS_REQUIRED) {
        const receipt: TxReceipt = {
          txId,
          action,
          tier: request.tier,
          amountKas: request.amountKas,
          from,
          to,
          createdAt: accepted.accepting_block_time ?? Date.now(),
          daaScore: accepted.accepting_block_blue_score!,
          confirmations,
          status: "confirmed",
        };
        clearApiCache();
        return receipt;
      }
      if (Date.now() > deadline) {
        throw new KaspaError(
          "NETWORK",
          `Transaction envoyée (${txId.slice(0, 12)}…) mais pas encore confirmée : ton abonnement apparaîtra dès qu'elle le sera.`,
        );
      }
      await sleep(1000);
    }
  },
};

/**
 * The listener's pass: the AccessPass covenant output if there is one,
 * otherwise a pass derived from payments made before the covenant.
 */
async function derivePass(owner: string): Promise<AccessPassState | null> {
  const [onChain, payments, refunds] = await Promise.all([
    findPass(owner, payAddress()),
    getPayments(owner, payAddress()),
    listRefunds().catch(() => []),
  ]);
  // A trial refunded on request ends the access at once (lib/access/trial.ts),
  // unless the listener has subscribed again since.
  const trial = trialOf(payments);
  const ended =
    Boolean(trial && refunds.some((r) => r.payTxId === trial.payTxId && r.from === owner && r.at <= trial.endsAt)) &&
    payments.filter((p) => p.status === "confirmed").length === 1;
  if (!onChain) {
    const pass = passFromPayments(owner, payments.filter((p) => !p.covenant));
    return pass && ended ? { ...pass, active: false } : pass;
  }
  const daa = await getVirtualDaa();
  const minted = payments.filter((p) => p.covenant && p.status === "confirmed").at(-1);
  return {
    owner,
    tier: onChain.tier,
    issuedAt: minted?.createdAt ?? Date.now(),
    expiresAt: daaToMs(onChain.state.expires, daa),
    pricePaidKas: TIERS[onChain.tier].priceKas,
    active: !ended,
    depositKas: sompiToKas(BigInt(onChain.amount)),
    closable: canClose(onChain, daa),
  };
}

function checkPayment(owner: string, payment: TxReceipt) {
  if (payment.status !== "confirmed" || payment.from !== owner) {
    throw new KaspaError("NETWORK", "Paiement non confirmé ou émis par un autre wallet.");
  }
}

const accessPass: AccessPassProvider = {
  kind: "testnet",

  async getState(owner) {
    // No payment address configured: nobody can hold a pass yet.
    try {
      payAddress();
    } catch {
      return null;
    }
    return derivePass(owner);
  },

  async mint(owner, _tier, payment) {
    checkPayment(owner, payment);
    const pass = await derivePass(owner);
    if (!pass) throw new KaspaError("NETWORK", "Pass pas encore visible sur la chaîne : il apparaîtra dans quelques secondes.");
    return pass;
  },

  async renew(owner, _tier, payment) {
    checkPayment(owner, payment);
    const pass = await derivePass(owner);
    if (!pass) throw new KaspaError("NETWORK", "Pass pas encore visible sur la chaîne : il apparaîtra dans quelques secondes.");
    return pass;
  },

  async close(owner) {
    const pass = await findPass(owner, payAddress());
    if (!pass) throw new KaspaError("NO_PASS", "Aucun pass à clôturer.");
    const txId = await closePass(pass, payAddress());
    clearApiCache();
    return txId;
  },

  revoke: async () => {
    throw new KaspaError("NOT_IMPLEMENTED", "La révocation d'un pass est gérée hors chaîne par Kasette.");
  },
};

const indexer: KaspaIndexer = {
  kind: "testnet",

  async getPayments(owner) {
    try {
      payAddress();
    } catch {
      return [];
    }
    return getPayments(owner, payAddress());
  },

  getDaaScore: getTipScore,
};

export const testnetProviders: KaspaProviders = { wallet, accessPass, indexer, requests: { list: listRequests, send: sendRequest },
  reviews: {
    reviewer: REVIEWER_ADDRESS,
    council: COUNCIL,
    request: requestReview,
    decide: decideReview,
    voteMember,
    voteSplit,
    depositBond,
    refundBond,
    reportRights,
    contestClaim,
    voteClaim,
    appealCase,
    applyToCommittee,
    reportComment,
    reportProfile,
    // A validator votes only while their pass is active (phase 11).
    list: () =>
      listReviews(async (a) => {
        const pass = await derivePass(a);
        return Boolean(pass?.active && pass.expiresAt > Date.now());
      }),
  },
  payouts: { treasury: TREASURY_ADDRESS, sendStatement, publishRoot, payOut, list: listStatements },
  refunds: { list: listRefunds, request: requestRefund, pay: payRefund },
  releases: { register: registerRelease, list: listReleases, edit: editRelease },
  comments: { address: COMMENTS_ADDRESS, post: postComment, hide: hideComment, list: listComments },
};
