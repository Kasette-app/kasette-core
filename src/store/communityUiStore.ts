"use client";

import { create } from "zustand";

/**
 * Re-render trigger for the simulated community service (its data lives in
 * localStorage): views read through `community`, and call `bump()` after a
 * change so every view showing community data refreshes. Also holds the
 * player's comment state: full panel, quick field, markers on the bar.
 */
type CommunityUi = {
  version: number;
  commentsOpen: boolean;
  composing: boolean;
  markers: boolean;
  bump: () => void;
  setCommentsOpen: (open: boolean) => void;
  setComposing: (on: boolean) => void;
  setMarkers: (on: boolean) => void;
};

export const useCommunityVersion = create<CommunityUi>()((set) => ({
  version: 0,
  commentsOpen: false,
  composing: false,
  markers: true,
  bump: () => set((s) => ({ version: s.version + 1 })),
  setCommentsOpen: (commentsOpen) => set({ commentsOpen }),
  setComposing: (composing) => set({ composing }),
  setMarkers: (markers) => set({ markers }),
}));
