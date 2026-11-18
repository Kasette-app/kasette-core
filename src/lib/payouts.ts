/**
 * User-centric revenue model.
 *
 * Each subscription is shared only among the artists that subscriber listened
 * to during the period, in proportion to listening time, after Kasette's
 * commission. Previews (non-subscribers) carry no money.
 *
 * Planned on-chain flow (KASETTE_ROADMAP.md, phase 7): listening reports signed
 * by wallets, monthly computation off-chain, Merkle root published on Kaspa,
 * payouts in KAS to each artist, then split by the release's revenue split.
 */
import { DAY_MS, KAS_USD_RATE, KASETTE_FEE_RATE, NETWORK_SHARE_RATE, SUBSCRIPTION_DAYS, TIERS } from "@/config/constants";
import type { AccessPassState, Tier } from "@/lib/kaspa/types";

export type Money = { usd: number; kas: number };

const money = (usd: number): Money => ({ usd, kas: usd / KAS_USD_RATE });
const scale = (m: Money, k: number): Money => ({ usd: m.usd * k, kas: m.kas * k });

/** Current (or last) 30-day period of a pass. */
export function passPeriod(pass: AccessPassState, now: number): { start: number; end: number } {
  const end = Math.min(now, pass.expiresAt);
  const periods = Math.max(1, Math.ceil((pass.expiresAt - end) / (SUBSCRIPTION_DAYS * DAY_MS)));
  // Renewals stack periods: the current one ends `periods - 1` periods before expiry.
  const periodEnd = pass.expiresAt - (periods - 1) * SUBSCRIPTION_DAYS * DAY_MS;
  return { start: periodEnd - SUBSCRIPTION_DAYS * DAY_MS, end: periodEnd };
}

export type ArtistPayout = { artistId: string; seconds: number; share: number; amount: Money };

export type SubscriptionPayout = {
  paid: Money;
  fee: Money;
  /** The network's share (comité, DAO treasury, hosts, curators). */
  network: Money;
  /** What goes to artists in total (paid − fee − network): 80 %. */
  toArtists: Money;
  artists: ArtistPayout[];
  listenedSeconds: number;
};

/** How one subscriber's payment for a period is shared out. */
export function subscriptionPayout(tier: Tier, listening: { artistId: string; seconds: number }[]): SubscriptionPayout {
  // What was actually paid, in both units (the KAS price is rounded to whole KAS).
  const paid: Money = { usd: TIERS[tier].priceUsd, kas: TIERS[tier].priceKas };
  const toArtists = scale(paid, 1 - KASETTE_FEE_RATE - NETWORK_SHARE_RATE);
  const byArtist = new Map<string, number>();
  for (const l of listening) byArtist.set(l.artistId, (byArtist.get(l.artistId) ?? 0) + l.seconds);
  const total = [...byArtist.values()].reduce((a, b) => a + b, 0);
  const artists = [...byArtist.entries()]
    .map(([artistId, seconds]) => ({ artistId, seconds, share: total ? seconds / total : 0, amount: scale(toArtists, total ? seconds / total : 0) }))
    .sort((a, b) => b.seconds - a.seconds);
  return { paid, fee: scale(paid, KASETTE_FEE_RATE), network: scale(paid, NETWORK_SHARE_RATE), toArtists, artists, listenedSeconds: total };
}

export type ArtistSimulation = {
  perTier: { tier: Tier; listeners: number; amount: Money }[];
  monthly: Money;
  yearly: Money;
  /** Average earned per listener per month. */
  perListener: Money;
};

/**
 * Artist's monthly revenue: listeners × share of their listening time spent on
 * the artist × what their subscription leaves for artists × the artist's own
 * share after the release split.
 */
export function simulateArtist(input: {
  listeners: number;
  /** 0..1 */
  listeningShare: number;
  /** Share of listeners per tier, 0..1, summing to 1. */
  tierMix: Record<Tier, number>;
  /** 0..1, after the revenue split with producers, mixers… */
  ownShare: number;
}): ArtistSimulation {
  const perTier = (Object.keys(TIERS) as Tier[]).map((tier) => {
    const listeners = input.listeners * input.tierMix[tier];
    const usd = listeners * TIERS[tier].priceUsd * (1 - KASETTE_FEE_RATE - NETWORK_SHARE_RATE) * input.listeningShare * input.ownShare;
    return { tier, listeners, amount: money(usd) };
  });
  const monthlyUsd = perTier.reduce((s, t) => s + t.amount.usd, 0);
  return {
    perTier,
    monthly: money(monthlyUsd),
    yearly: money(monthlyUsd * 12),
    perListener: money(input.listeners ? monthlyUsd / input.listeners : 0),
  };
}
