"use client";

/** Interface and listening preferences, remembered per browser. */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { TIER_ORDER } from "@/config/constants";
import type { Tier } from "@/lib/kaspa/types";
import { DEFAULT_MODE, DEFAULT_PALETTE, PALETTES, type PaletteId, type ThemeMode } from "@/lib/theme";

/** Highest quality the listener wants streamed ("AUTO" = whatever the pass allows). */
export type StreamQuality = "AUTO" | Tier;

type UiState = {
  sidebarCollapsed: boolean;
  palette: PaletteId;
  mode: ThemeMode;
  /** Play the next track of the queue when one ends. */
  autoplayNext: boolean;
  /** Seconds of crossfade between tracks (0: none). */
  crossfade: number;
  /** Bring tracks to the same perceived loudness (off by default: an opt-in). */
  normalize: boolean;
  streamQuality: StreamQuality;
  /** Playback speed (1 = normal). */
  playbackRate: number;
  /** Seconds the player jumps back / forward. */
  skipBack: number;
  skipForward: number;
  /** Show informational toasts (errors and confirmations always show). */
  infoToasts: boolean;
  /** Community comments in the player (markers, quick field, panel button). */
  comments: boolean;
  /** K7, the listening companion (header band, mini player, big player). */
  k7: boolean;
  toggleSidebar: () => void;
  setPalette: (palette: PaletteId) => void;
  setMode: (mode: ThemeMode) => void;
  setPreferences: (patch: Partial<Pick<UiState, "autoplayNext" | "crossfade" | "normalize" | "streamQuality" | "infoToasts" | "comments" | "k7" | "playbackRate" | "skipBack" | "skipForward">>) => void;
};

/** Crossfade lengths offered in the preferences, in seconds. */
export const CROSSFADES = [0, 3, 6, 10];

/** Playback speeds offered by the player. */
export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

/** Jump lengths offered in the preferences, in seconds. */
export const SKIP_CHOICES = [5, 10, 15, 30, 45, 60];


export const useUi = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      palette: DEFAULT_PALETTE,
      mode: DEFAULT_MODE,
      autoplayNext: true,
      crossfade: 0,
      normalize: false,
      streamQuality: "AUTO",
      playbackRate: 1,
      skipBack: 15,
      skipForward: 30,
      infoToasts: true,
      comments: true,
      k7: true,
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setPalette: (palette) => set({ palette }),
      setMode: (mode) => set({ mode }),
      setPreferences: (patch) => set(patch),
    }),
    {
      name: "kasette.ui",
      skipHydration: true,
      partialize: ({ sidebarCollapsed, palette, mode, autoplayNext, crossfade, normalize, streamQuality, infoToasts, comments, k7, playbackRate, skipBack, skipForward }) => ({
        sidebarCollapsed,
        palette,
        mode,
        autoplayNext,
        crossfade,
        normalize,
        streamQuality,
        infoToasts,
        comments,
        k7,
        playbackRate,
        skipBack,
        skipForward,
      }),
      // Keep only current settings with valid values, so leftovers of removed
      // features (an old palette, a dropped option) don't linger.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<UiState>;
        return {
          ...current,
          ...(typeof p.sidebarCollapsed === "boolean" && { sidebarCollapsed: p.sidebarCollapsed }),
          ...(PALETTES.some((x) => x.id === p.palette) && { palette: p.palette }),
          ...(["dark", "light", "system"].includes(p.mode as string) && { mode: p.mode }),
          ...(typeof p.autoplayNext === "boolean" && { autoplayNext: p.autoplayNext }),
          ...(CROSSFADES.includes(p.crossfade as number) && { crossfade: p.crossfade }),
          ...(typeof p.normalize === "boolean" && { normalize: p.normalize }),
          ...((p.streamQuality === "AUTO" || TIER_ORDER.includes(p.streamQuality as Tier)) && { streamQuality: p.streamQuality }),
          ...(typeof p.infoToasts === "boolean" && { infoToasts: p.infoToasts }),
          ...(typeof p.comments === "boolean" && { comments: p.comments }),
          ...(typeof p.k7 === "boolean" && { k7: p.k7 }),
          ...(PLAYBACK_RATES.includes(p.playbackRate as number) && { playbackRate: p.playbackRate }),
          ...(SKIP_CHOICES.includes(p.skipBack as number) && { skipBack: p.skipBack }),
          ...(SKIP_CHOICES.includes(p.skipForward as number) && { skipForward: p.skipForward }),
        };
      },
      // Write the cleaned state back right away.
      onRehydrateStorage: () => () => useUi.setState({}),
    },
  ),
);
