/**
 * Public profiles (pseudonym and photo), carried by the chain so that
 * everyone sees the same ones: `kasette:profile:1:{n, p}` written by the
 * account itself (or its built-in wallet). The latest one counts.
 *
 * A profile can be reported to the listening committee; when the committee
 * removes it, every version published up to the decision is hidden, and the
 * account shows as « Abonné » with a plain avatar until it publishes a new one.
 */

import reservedHashes from "@/data/reserved-names.hash.json";
import { LOOKALIKE_MIN, hashKey, lookalikeKey, nameKey } from "./nameKeys";
import type { CoverArt } from "@/types/catalog";

export type ProfileLink = { label: string; url: string };
export type ProfilePattern = CoverArt["pattern"];
/** The page's background: a generative motif, or an image hosted on a node. */
export type ProfileBackground = { pattern: ProfilePattern; hue: number; url?: string };
export const PROFILE_PATTERNS: ProfilePattern[] = ["grid", "rings", "wave", "bars", "noise", "orbit"];
export const DEFAULT_BACKGROUND: ProfileBackground = { pattern: "rings", hue: 196 };
/** Long enough for a node link, short enough for the profile transaction. */
export const MAX_BACKGROUND_URL = 400;

/** K7 in the listening room: its level (0-4) and the genre listened to most. */
export type ProfileRoom = { level: number; genre: string };
const ROOM_GENRES = ["hiphop", "electro", "jazz", "ambient", "rock", "none"];
/** Untrusted chain data → a room entry, or nothing. */
export function cleanRoom(r: unknown): ProfileRoom | undefined {
  if (!r || typeof r !== "object") return undefined;
  const { level, genre } = r as { level?: unknown; genre?: unknown };
  const l = Math.round(Number(level));
  if (!Number.isFinite(l) || l < 0 || l > 4) return undefined;
  return { level: l, genre: ROOM_GENRES.includes(String(genre)) ? String(genre) : "none" };
}

export type ProfilePost = {
  wallet: string;
  name: string;
  photo?: string;
  bio?: string;
  links?: ProfileLink[];
  background?: ProfileBackground;
  showBadges?: boolean;
  seasons?: string[];
  /** In the listening room (chosen by the listener): K7's level and the genre it listens to most. */
  room?: ProfileRoom;
  at: number;
  txId: string;
};
export type PublicProfile = {
  name: string;
  photo?: string;
  bio?: string;
  links?: ProfileLink[];
  background?: ProfileBackground;
  /** The listener chose to show their badges (and these seasons won). */
  showBadges?: boolean;
  seasons?: string[];
  /** In the listening room (chosen by the listener): K7's level and the genre it listens to most. */
  room?: ProfileRoom;
  at: number;
};

/** Small JPEG data URLs only: what fits in a transaction. 16 000 characters ≈ 12 KB of image. */
export const PHOTO_RE = /^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/;
export const MAX_PHOTO_CHARS = 16_000;
export const MAX_NAME = 40;
/** The page's presentation: a few lines, kept short enough for a transaction. */
export const MAX_BIO = 600;
/** Where to find the artist: four https links at most, short enough for the same transaction. */
export const MAX_LINKS = 4;
export const MAX_LINK_LABEL = 24;
export const MAX_LINK_URL = 140;

/**
 * Keeps only links a page can safely show: https, short, labelled, no duplicates.
 * Shared by the editor and the chain reader so both agree on what is accepted.
 */
export function cleanLinks(input: unknown): ProfileLink[] {
  if (!Array.isArray(input)) return [];
  const out: ProfileLink[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const label = String((raw as ProfileLink).label ?? "").trim().slice(0, MAX_LINK_LABEL);
    const url = String((raw as ProfileLink).url ?? "").trim();
    if (!label || url.length > MAX_LINK_URL) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    // No javascript:, no mailto:, no plain http: a profile link leaves for an https page.
    if (parsed.protocol !== "https:") continue;
    if (seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    out.push({ label, url: parsed.href });
    if (out.length === MAX_LINKS) break;
  }
  return out;
}

/**
 * A background the artist picked: a known motif and a hue, or an https image.
 * Anything else is ignored, so a page never renders art from a hand-written
 * payload (no `javascript:`, no foreign scheme).
 */
export function cleanBackground(input: unknown): ProfileBackground | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = input as ProfileBackground;
  const pattern = PROFILE_PATTERNS.includes(raw.pattern) ? raw.pattern : undefined;
  const hueRaw = Number(raw.hue);
  const hue = Number.isFinite(hueRaw) ? Math.round(((hueRaw % 360) + 360) % 360) : undefined;
  const urlRaw = typeof raw.url === "string" ? raw.url.trim() : "";
  const url = /^https:\/\/[^\s]+$/i.test(urlRaw) && urlRaw.length <= MAX_BACKGROUND_URL ? urlRaw : undefined;
  // An image alone is enough; the motif stays as the fallback while it loads.
  if (!pattern || hue === undefined) return url ? { ...DEFAULT_BACKGROUND, url } : undefined;
  return url ? { pattern, hue, url } : { pattern, hue };
}

// ---------- names: first come, first served ----------

export { nameKey, lookalikeKey } from "./nameKeys";

/**
 * Known artists' names: nobody can take them, as a pseudonym or a release,
 * until the artist claims theirs (artist verification). Their look-alikes are
 * refused too: « Drake Official », « DrakeMusic », « The Drake », « Drake93 ».
 * The site only knows their fingerprints (src/data/reserved-names.hash.json,
 * built by scripts/build-reserved-names.mjs): it recognises a reserved name
 * without ever listing them.
 */
export const RESERVED = "reserved";
const RESERVED_EXACT = new Set((reservedHashes as { exact: string[] }).exact);
const RESERVED_LOOKALIKE = new Map(Object.entries((reservedHashes as { lookalike: Record<string, string> }).lookalike));

/** The reserved name `name` stands for (its fingerprint), exactly or as a look-alike, if any. */
export function reservedMatch(name: string): string | null {
  const exact = nameKey(name);
  if (!exact) return null;
  const h = hashKey(exact);
  if (RESERVED_EXACT.has(h)) return h;
  const look = lookalikeKey(name);
  return look.length >= LOOKALIKE_MIN ? (RESERVED_LOOKALIKE.get(hashKey(look)) ?? null) : null;
}

/** Owners map key of a reserved name, apart from plain names. */
const reservedSlot = (fingerprint: string) => `#${fingerprint}`;

/**
 * Who owns each name: the first wallet that published it in a profile
 * (chain or node date), or the artist it is reserved for. Everyone computes
 * the same result from public data. A wallet keeps a name it once held, even
 * after renaming, so nobody can take it over by waiting. A known artist's
 * name belongs to nobody until the verified artist is in `reserved`.
 */
export function nameOwners(posts: Pick<ProfilePost, "wallet" | "name" | "at">[], reserved: { name: string; wallet: string }[] = []): Map<string, string> {
  const owners = new Map<string, string>();
  for (const r of reserved) {
    const match = reservedMatch(r.name);
    const k = match ? reservedSlot(match) : nameKey(r.name);
    if (k && !owners.has(k)) owners.set(k, r.wallet);
  }
  for (const p of [...posts].sort((a, b) => a.at - b.at)) {
    const name = String(p.name ?? "").trim().slice(0, MAX_NAME);
    const k = nameKey(name);
    // A known artist's name (or a look-alike) is not taken by writing it in a profile.
    if (!k || owners.has(k) || reservedMatch(name)) continue;
    owners.set(k, p.wallet);
  }
  return owners;
}

/** Who `name` belongs to, counting reserved names and their look-alikes. */
function ownerOf(name: string, owners: Map<string, string>): string | undefined {
  const match = reservedMatch(name);
  if (match) return owners.get(reservedSlot(match)) ?? RESERVED;
  return owners.get(nameKey(name));
}

/** The name as shown: a name owned by another wallet carries the end of the author's address. */
export function shownName(name: string, wallet: string, owners: Map<string, string>): string {
  const owner = ownerOf(name, owners);
  return owner && owner !== wallet ? `${name} · ${wallet.slice(-4)}` : name;
}

/** Whether `wallet` may take `name` (free, or already theirs). */
export const nameFreeFor = (name: string, wallet: string, owners: Map<string, string>) => {
  const owner = ownerOf(name, owners);
  return !owner || owner === wallet;
};

export function resolveProfiles(posts: ProfilePost[], removals: { wallet: string; at: number }[]): Map<string, PublicProfile> {
  const removedUntil = new Map<string, number>();
  for (const r of removals) removedUntil.set(r.wallet, Math.max(removedUntil.get(r.wallet) ?? 0, r.at));
  const out = new Map<string, PublicProfile>();
  for (const p of [...posts].sort((a, b) => a.at - b.at)) {
    if (p.at <= (removedUntil.get(p.wallet) ?? -1)) continue;
    // Chain payloads are untrusted JSON: coerce before touching a string method.
    const name = String(p.name ?? "").trim().slice(0, MAX_NAME);
    if (!name) continue;
    const photo = p.photo && PHOTO_RE.test(p.photo) && p.photo.length <= MAX_PHOTO_CHARS ? p.photo : undefined;
    const bio = typeof p.bio === "string" && p.bio.trim() ? p.bio.trim().slice(0, MAX_BIO) : undefined;
    const links = cleanLinks(p.links);
    const background = cleanBackground(p.background);
    out.set(p.wallet, {
      name,
      ...(photo && { photo }),
      ...(bio && { bio }),
      ...(links.length > 0 && { links }),
      ...(background && { background }),
      ...(p.showBadges && { showBadges: true, seasons: Array.isArray(p.seasons) ? p.seasons.filter((x) => /^S\d{1,3}$/.test(String(x))) : [] }),
      ...(cleanRoom(p.room) && { room: cleanRoom(p.room) }),
      at: p.at,
    });
  }
  return out;
}
