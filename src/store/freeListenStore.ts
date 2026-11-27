"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * The one track a visitor without a subscription gets in full.
 *
 * The home page promises whole tracks, so the first thing a stranger plays is
 * played to the end — once, in this browser. Everything after it follows the
 * usual rule (a 30-second preview without a pass), which is what the
 * subscription page says and what pays the artists.
 */
type FreeListenState = {
  /** The track the offer was spent on, if it was. */
  trackId: string | null;
  /** Spends the offer on `trackId`; does nothing once it is spent. */
  offer: (trackId: string) => void;
};

export const useFreeListen = create<FreeListenState>()(
  persist(
    (set, get) => ({
      trackId: null,
      offer: (trackId) => {
        if (get().trackId) return;
        set({ trackId });
      },
    }),
    { name: "kasette.free-listen", skipHydration: true },
  ),
);

/** True for the track the visitor's single free listen was spent on. */
export const useFreeListenFor = (trackId: string | undefined) => useFreeListen((s) => Boolean(trackId) && s.trackId === trackId);
