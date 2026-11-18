"use client";

/**
 * What the listener spends in KAS outside the subscription: messages, comments,
 * tips, profile updates… Every `sendKaspa` that is not a pass payment nor a
 * top-up of the built-in wallet is recorded here, with its kind read from the
 * payload. Kept per browser (no server), and shown on /depenses.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type SpendKind =
  | "message"
  | "comment"
  | "recommendation"
  | "tip"
  | "news"
  | "profile"
  | "release"
  | "request"
  | "report"
  | "committee"
  | "other";

export type Spend = {
  at: number;
  sompi: number;
  kind: SpendKind;
  /** Where it went (an artist, the treasury, the registry…). */
  to: string;
  txId: string;
  /** 2 = fee-based cost. Entries without it were recorded as the self-send amount. */
  v?: number;
};

type SpendingState = {
  spends: Spend[];
  /** Journal cleared at this time: nothing older may come back on rehydration. */
  clearedAt: number;
  add: (spend: Spend) => void;
  clear: () => void;
};

/** Newest first, capped: it is a journal, not the chain. */
export const useSpending = create<SpendingState>()(
  persist(
    (set, get) => ({
      spends: [],
      clearedAt: 0,
      add: (spend) => set({ spends: [spend, ...get().spends].slice(0, 500) }),
      clear: () => {
        set({ spends: [], clearedAt: Date.now() });
        // Belt and braces: nothing left to rehydrate if the write above is delayed.
        try {
          localStorage.removeItem("kasette.spending");
        } catch {
          // Storage unavailable: the in-memory clear is all we can do.
        }
      },
    }),
    { name: "kasette.spending", skipHydration: true, merge: mergeSpends },
  ),
);

/** Rehydration must not drop entries recorded before it ran, nor duplicate them. */
export function mergeSpends(persisted: unknown, current: SpendingState): SpendingState {
  const stored = (persisted as { spends?: Spend[]; clearedAt?: number } | undefined)?.spends ?? [];
  const persistedCleared = (persisted as { clearedAt?: number } | undefined)?.clearedAt ?? 0;
  // A clear must survive a reload, even if an older copy is still in storage.
  const clearedAt = Math.max(current.clearedAt ?? 0, persistedCleared);
  const byTx = new Map<string, Spend>();
  for (const spend of [...current.spends, ...stored]) {
    if (!spend || typeof spend.txId !== "string") continue;
    if (spend.at <= clearedAt) continue;
    byTx.set(spend.txId, repairSpend(spend));
  }
  return {
    ...current,
    clearedAt,
    spends: [...byTx.values()].sort((a, b) => b.at - a.at).slice(0, 500),
  };
}

/** Actions that really send 0.2 KAS to the treasury or the registry, on top of the fee. */
const PAYING: ReadonlySet<SpendKind> = new Set<SpendKind>(["release", "request", "report", "committee"]);
const PAYING_SOMPI = 20_000_000;

/**
 * Older entries stored the amount of the payload self-send (0.2 or 1 KAS),
 * which comes back to the same wallet. Their real cost is the fee.
 */
export function repairSpend(spend: Spend): Spend {
  const amount = Number(spend.sompi) || 0;
  if (spend.v === 2) {
    // Those were briefly reduced to the fee alone; they do pay 0.2 KAS.
    if (PAYING.has(spend.kind) && amount < 1_000_000) {
      return { ...spend, sompi: PAYING_SOMPI + DEFAULT_ACTION_FEE_SOMPI };
    }
    return { ...spend, sompi: amount };
  }
  if (FEE_ONLY.has(spend.kind) && amount > 10_000) {
    return { ...spend, sompi: DEFAULT_ACTION_FEE_SOMPI, v: 2 };
  }
  return { ...spend, sompi: amount, v: 2 };
}

const decode = (payload: string): string => {
  if (!payload) return "";
  try {
    return new TextDecoder().decode(Uint8Array.from(payload.match(/../g) ?? [], (h) => parseInt(h, 16)));
  } catch {
    return "";
  }
};

/** The kind of a spend from its payload; null when it is not a spend we count. */
export function classifySpend(payload: string): SpendKind | null {
  const text = decode(payload);
  // The pass itself, and moving KAS into the built-in wallet, are not spends.
  if (text.startsWith("kasette:2:") || text.startsWith("kasette:1:") || text.startsWith("kasette:session:")) return null;
  if (text.startsWith("kasette:msg:")) return "message";
  if (text.startsWith("kasette:comment:") || text.startsWith("kasette:reaction:")) return "comment";
  if (text.startsWith("kasette:recommend:")) return "recommendation";
  if (text.startsWith("kasette:tip:")) return "tip";
  if (text.startsWith("kasette:news:")) return "news";
  if (text.startsWith("kasette:profile:")) return "profile";
  if (text.startsWith("kasette:release:") || text.startsWith("kasette:releaseedit:")) return "release";
  if (text.startsWith("kasette:poke:")) return "request";
  if (
    text.startsWith("kasette:rights:") ||
    text.startsWith("kasette:contest:") ||
    text.startsWith("kasette:creport:") ||
    text.startsWith("kasette:review:") ||
    text.startsWith("kasette:decision:")
  )
    return "report";
  if (
    text.startsWith("kasette:member:") ||
    text.startsWith("kasette:nodevote:") ||
    text.startsWith("kasette:bond:") ||
    text.startsWith("kasette:unbond:") ||
    text.startsWith("kasette:split:")
  )
    return "committee";
  return "other";
}

/** Records a send, unless it is a pass payment or a wallet top-up. */
export function recordSpend(send: { to: string; sompi: number; payload?: string; txId: string; feeSompi?: number }): void {
  const kind = classifySpend(send.payload ?? "");
  if (!kind) return;
  const amount = Number(send.sompi) || 0;
  const fee = Number(send.feeSompi ?? send.sompi) || 0;
  // A payload self-send moves nothing: the fee is the cost. A tip (or a bond) moves coins.
  const cost = FEE_ONLY.has(kind) ? fee : amount + fee;
  useSpending.getState().add({ at: Date.now(), sompi: cost, kind, to: send.to, txId: send.txId, v: 2 });
}

/** A message or a comment costs its network fee, about 0,002 KAS (210 000 sompi). */
export const DEFAULT_ACTION_FEE_SOMPI = 210_000;

/**
 * Kaspa's relay fee is 100 sompi per gram of mass (measured on chain, Nov.
 * 2026: subscription payments pay 204 400 sompi for 2 040 g). A payload
 * self-send weighs about 2.1 kg (1 p2pk input, 2 outputs, signature, blank
 * transaction) plus one gram per payload byte.
 */
export function estimateFeeSompi(payloadHex: string): number {
  const bytes = Math.ceil((payloadHex?.length ?? 0) / 2);
  return 100 * Math.max(1_000, 2_100 + bytes);
}

/**
 * Kinds whose transaction is a self-send with a payload: only the fee leaves the
 * wallet. Releases, requests, reports and committee votes really send 0.2 KAS
 * (or more) to the treasury or the registry, so they cost amount + fee.
 */
const FEE_ONLY: ReadonlySet<SpendKind> = new Set<SpendKind>(["message", "comment", "recommendation", "news", "profile"]);

/** Average fee of the message and comment sends kept here, so the estimate is the user's own. */
export function typicalActionFee(spends: Spend[], fallback = DEFAULT_ACTION_FEE_SOMPI): number {
  const fees = spends.filter((s) => (s.kind === "message" || s.kind === "comment") && s.sompi > 0).map((s) => s.sompi);
  if (fees.length === 0) return fallback;
  return Math.round(fees.reduce((sum, fee) => sum + fee, 0) / fees.length);
}

/** Totals for the page: today, the last 30 days, and everything kept. */
export function spendingTotals(spends: Spend[], now = Date.now()): { today: number; month: number; all: number } {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const since = startOfDay.getTime();
  const month = now - 30 * 86_400_000;
  const totals = { today: 0, month: 0, all: 0 };
  for (const s of spends) {
    const sompi = Number(s.sompi) || 0;
    totals.all += sompi;
    if (s.at >= month) totals.month += sompi;
    if (s.at >= since) totals.today += sompi;
  }
  return totals;
}

/** Totals per kind, from the biggest to the smallest. */
export function spendingByKind(spends: Spend[]): { kind: SpendKind; sompi: number }[] {
  const map = new Map<SpendKind, number>();
  for (const s of spends) map.set(s.kind, (map.get(s.kind) ?? 0) + (Number(s.sompi) || 0));
  return [...map].map(([kind, sompi]) => ({ kind, sompi })).sort((a, b) => b.sompi - a.sompi);
}
