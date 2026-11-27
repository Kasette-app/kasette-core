"use client";

/**
 * Artist studio: releases (single, EP, album) being prepared. Upload and
 * publication are simulated; the future flow pins each master and the cover
 * to IPFS, then registers the CIDs and the revenue split.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { qualityFor, formatFromName, type MasterInfo } from "@/lib/audio/inspect";
import type { Tier } from "@/lib/kaspa/types";
import type { Ownership } from "@/lib/import/ownership";
import type { CoverArt } from "@/types/catalog";

export type ReleaseKind = "single" | "ep" | "album";

/** Usual distributor rules for the number of tracks. */
export const RELEASE_KINDS: Record<ReleaseKind, { label: string; noun: string; min: number; max: number }> = {
  single: { label: "Single", noun: "single", min: 1, max: 3 },
  ep: { label: "EP", noun: "EP", min: 4, max: 6 },
  album: { label: "Album", noun: "album", min: 7, max: 30 },
};

export type RevenueSplit = {
  id: string;
  role: string;
  address: string;
  percent: number;
  /** Kept as is when the other shares are adjusted. */
  locked?: boolean;
};

export type ReleaseTrack = {
  id: string;
  title: string;
  fileName: string;
  fileSize: number;
  master: MasterInfo;
  /** Best quality the artist publishes (≤ master.maxQuality); lower tiers are derived from it. */
  quality: Tier;
  /** Plain-text lyrics of this track, uploaded as a small file on the nodes. */
  lyrics?: string;
  /** From an imported release (Spotify link), when the master was matched to one of its tracks. */
  isrc?: string;
};

export type ReleaseCover =
  | { kind: "generated"; art: CoverArt }
  /** Square JPEG preview (≤ 600 px) and the original image size. */
  | { kind: "image"; dataUrl: string; width: number; height: number };

export type Release = {
  id: string;
  kind: ReleaseKind;
  title: string;
  genres: string[];
  cover: ReleaseCover;
  requiredTier: Tier;
  notes?: string;
  /** Plain-text lyrics, uploaded as a small file on the nodes (one per release). */
  lyrics?: string;
  tracks: ReleaseTrack[];
  splits: RevenueSplit[];
  /** Artist name shown in the catalogue. */
  artistName?: string;
  /** Fictional IPFS CID, set once "uploaded". */
  cid?: string;
  /** Prefilled from an existing release (MusicBrainz, Spotify): publishing it needs an ownership proof. */
  imported?: { source: string; url: string; upc?: string; artists: string[]; artistIds?: string[] };
  ownership?: Ownership;
  /** Transaction registering the release with the treasury (testnet): its payout key is `release:<id>`. */
  registryTxId?: string;
  /** When the artist attested that no exclusive contract prevents this release. */
  attestedAt?: number;
  /**
   * Phase 8: each track's file is encrypted before upload; its key (base64)
   * lives here, in the artist's browser and key backup. Without it, every
   * copy of the file is unreadable.
   */
  trackKeys?: Record<string, string>;
  /** When the keys were handed to the key gateway (subscribers can then listen). */
  keysDepositedAt?: number;
  /** The keys were destroyed: the release is erased for good, copies included. */
  erasedAt?: number;
  /** review: imported, waiting for Kasette to check the profile proof by hand. */
  status: "draft" | "review" | "uploading" | "published";
  /** Hidden from the catalogue (still registered on chain for payouts). */
  visible?: boolean;
  /** Offered free by the artist: whole listens without a subscription, standard quality. */
  free?: boolean;
  progress: number;
  createdAt: number;
};

type StudioState = {
  releases: Release[];
  addRelease: (release: Omit<Release, "id" | "status" | "progress" | "createdAt">) => string;
  publish: (id: string) => Promise<void>;
  /** Records the ownership proof; a profile proof sends the release to manual review. */
  prove: (id: string, ownership: Ownership, attestedAt: number) => void;
  setRegistry: (id: string, registryTxId: string) => void;
  /** Title, genre or visibility changed from the studio (the chain keeps the edit). */
  setReleaseMeta: (id: string, patch: { title?: string; genres?: string[]; visible?: boolean }) => void;
  /** Replaces the local lyrics draft after a hosted text was edited on chain. */
  setReleaseLyrics: (id: string, lyrics: Record<string, string>) => void;
  setTrackKeys: (id: string, keys: Record<string, string>) => void;
  markKeysDeposited: (id: string) => void;
  /** Destroys the tracks' keys: what was uploaded becomes unreadable everywhere. */
  eraseForGood: (id: string) => void;
  /** The upload is over and the release is published. */
  endPublish: (id: string) => void;
  /** Real upload progress (0–100): the release shows as uploading meanwhile. */
  setProgress: (id: string, progress: number) => void;
  /** Kasette's answer to a profile proof: approved goes back to draft (publishable), refused too, with the reason. */
  settleReview: (id: string, decision: NonNullable<Extract<Ownership, { method: "profile" }>["decision"]>) => void;
  remove: (id: string) => void;
};

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const fakeCid = () =>
  "bafybei" + Array.from(crypto.getRandomValues(new Uint8Array(52)), (b) => B32[b % 32]).join("");

/** v0 drafts had one file and one genre per release. */
type ReleaseV0 = {
  id: string;
  title: string;
  genre: string;
  requiredTier: Tier;
  notes?: string;
  fileName: string;
  fileSize: number;
  cid?: string;
  splits: RevenueSplit[];
  status: Release["status"];
  progress: number;
  createdAt: number;
};

function migrateV0(r: ReleaseV0): Release {
  const format = formatFromName(r.fileName) ?? "mp3";
  const lossless = format === "wav" || format === "flac" || format === "aiff";
  const maxQuality = qualityFor(lossless, {});
  return {
    id: r.id,
    kind: "single",
    title: r.title,
    genres: r.genre ? [r.genre] : [],
    cover: { kind: "generated", art: { hue: (r.createdAt / 1000) % 360, pattern: "rings" } },
    requiredTier: r.requiredTier,
    notes: r.notes,
    tracks: [
      { id: `${r.id}-1`, title: r.title, fileName: r.fileName, fileSize: r.fileSize, master: { format, lossless, warnings: [], maxQuality }, quality: maxQuality },
    ],
    splits: r.splits,
    cid: r.cid,
    status: r.status,
    progress: r.progress,
    createdAt: r.createdAt,
  };
}

export const useStudio = create<StudioState>()(
  persist(
    (set, get) => {
      const patch = (id: string, change: Partial<Release>) =>
        set({ releases: get().releases.map((r) => (r.id === id ? { ...r, ...change } : r)) });

      return {
        releases: [],

        addRelease: (release) => {
          const id = `rl-${Date.now().toString(36)}`;
          set({
            releases: [{ ...release, id, status: "draft", progress: 0, createdAt: Date.now() }, ...get().releases],
          });
          return id;
        },

        prove: (id, ownership, attestedAt) =>
          // A profile proof is a declaration: the release can be published at once,
          // reports and the committee are the backstop (no manual review first).
          patch(id, { ownership, attestedAt }),

        setRegistry: (id, registryTxId) => patch(id, { registryTxId }),
        setReleaseMeta: (id, change) => patch(id, change),
        setReleaseLyrics: (id, lyrics) =>
          set({
            releases: get().releases.map((r) =>
              r.id === id ? { ...r, tracks: r.tracks.map((t) => (lyrics[t.id] !== undefined ? { ...t, lyrics: lyrics[t.id] } : t)) } : r,
            ),
          }),
        setTrackKeys: (id, trackKeys) => patch(id, { trackKeys }),
        markKeysDeposited: (id) => patch(id, { keysDepositedAt: Date.now() }),
        eraseForGood: (id) => patch(id, { trackKeys: undefined, erasedAt: Date.now() }),

        settleReview: (id, decision) => {
          const r = get().releases.find((x) => x.id === id);
          if (r?.ownership?.method !== "profile") return;
          patch(id, { ownership: { ...r.ownership, decision }, status: "draft" });
        },

        publish: async (id) => {
          patch(id, { status: "uploading", progress: 0 });
          for (let p = 10; p <= 100; p += 10) {
            await new Promise((r) => setTimeout(r, 180));
            patch(id, { progress: p });
          }
          patch(id, { status: "published", cid: fakeCid() });
        },

        /** Real progress, from the file uploads themselves (one bar, no theatre). */
        setProgress: (id, progress) => patch(id, { status: "uploading", progress: Math.max(0, Math.min(100, Math.round(progress))) }),
        endPublish: (id) => patch(id, { status: "published", progress: 100 }),

        remove: (id) => set({ releases: get().releases.filter((r) => r.id !== id) }),
      };
    },
    {
      name: "kasette.studio",
      version: 2,
      skipHydration: true,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as { releases?: unknown[] };
        if (version === 0) state.releases = (state.releases ?? []).map((r) => migrateV0(r as ReleaseV0));
        // v1 masters had no `warnings` list.
        if (version < 2)
          state.releases = (state.releases as Release[]).map((r) => ({
            ...r,
            tracks: r.tracks.map((t) => ({ ...t, master: { ...t.master, warnings: t.master.warnings ?? [] } })),
          }));
        return state as StudioState;
      },
      // An interrupted upload comes back as a draft.
      merge: (persisted, current) => {
        const releases = ((persisted as Partial<StudioState>)?.releases ?? []).map((r) =>
          r.status === "uploading" ? { ...r, status: "draft" as const, progress: 0 } : r,
        );
        return { ...current, releases };
      },
    },
  ),
);
