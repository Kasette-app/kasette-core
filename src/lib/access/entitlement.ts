/**
 * Access rules, shared by the player and the UI. On testnet the same rules
 * apply to the AccessPass read from the covenant.
 */
import { DAY_MS, EXPIRING_SOON_DAYS, FREE_ACCESS, MAX_REQUIRED_TIER, TIERS } from "@/config/constants";
import type { AccessPassState, PassStatus, Tier } from "@/lib/kaspa/types";
import type { Track } from "@/types/catalog";

export function passStatus(pass: AccessPassState | null, now: number): PassStatus {
  if (!pass) return "NONE";
  if (!pass.active) return "REVOKED";
  if (pass.expiresAt <= now) return "EXPIRED";
  if (pass.expiresAt - now <= EXPIRING_SOON_DAYS * DAY_MS) return "EXPIRING";
  return "ACTIVE";
}

export const isPassValid = (pass: AccessPassState | null, now: number) => {
  const status = passStatus(pass, now);
  return status === "ACTIVE" || status === "EXPIRING";
};

export type Entitlement =
  | { kind: "full"; quality: Tier }
  /** 30-second preview; `reason` drives the upsell message. */
  | { kind: "preview"; reason: "no-pass" | "expired" | "tier-too-low"; needed: Tier };

export function entitlementFor(
  track: Pick<Track, "requiredTier" | "maxQuality" | "kind" | "free">,
  pass: AccessPassState | null,
  now: number,
  /** The visitor's one free full listen was spent on this track (freeListenStore). */
  freeListen = false,
): Entitlement {
  // Podcasts follow the same rule as music: a subscription, or a 30-second preview.
  // Releases reserved to Hi-Res before every feature opened at Hi-Fi count as Hi-Fi.
  const required = minTier(track.requiredTier, MAX_REQUIRED_TIER);
  const status = passStatus(pass, now);
  /** A preview, unless the visitor's single free listen lands on this track. */
  const preview = (reason: "no-pass" | "expired" | "tier-too-low", needed: Tier): Entitlement =>
    // Free access (FREE_ACCESS): whole tracks in standard quality; higher
    // qualities wait for the subscriptions.
    freeListen || FREE_ACCESS ? { kind: "full", quality: "STANDARD" } : { kind: "preview", reason, needed };
  // A release the artist offers free plays whole without a pass — in standard
  // quality, which is the free tier's quality. A pass that covers it still
  // gets its own quality through the normal rule below.
  if (track.free && (!pass || status === "NONE" || status === "EXPIRED" || status === "REVOKED" || TIERS[pass.tier].rank < TIERS[required].rank)) {
    return { kind: "full", quality: "STANDARD" };
  }
  if (!pass || status === "NONE") return preview("no-pass", required);
  if (status === "EXPIRED" || status === "REVOKED") return preview("expired", required);
  if (TIERS[pass.tier].rank < TIERS[required].rank) return preview("tier-too-low", required);
  return { kind: "full", quality: minTier(pass.tier, track.maxQuality) };
}

export const minTier = (a: Tier, b: Tier): Tier => (TIERS[a].rank <= TIERS[b].rank ? a : b);

/** Quality actually streamed: what the pass allows, capped by the listener's preference. */
export const cappedQuality = (allowed: Tier, preference: Tier | "AUTO"): Tier => (preference === "AUTO" ? allowed : minTier(allowed, preference));
