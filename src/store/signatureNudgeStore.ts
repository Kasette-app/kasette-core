"use client";

/**
 * Counts the signatures Kastle asks for. After five in fifteen minutes, the
 * site suggests the Kasette wallet, which signs on this device without a window.
 * The reminder can be silenced for good (a checkbox in the popup).
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

const WINDOW_MS = 15 * 60_000;
const THRESHOLD = 5;
const SNOOZE_MS = 30 * 60_000;

type NudgeState = {
  stamps: number[];
  muted: boolean;
  snoozedUntil: number;
  visible: boolean;
  note: () => void;
  close: (mute: boolean) => void;
};

export const useSignatureNudge = create<NudgeState>()(
  persist(
    (set, get) => ({
      stamps: [],
      muted: false,
      snoozedUntil: 0,
      visible: false,
      note: () => {
        const now = Date.now();
        const stamps = [...get().stamps, now].filter((at) => now - at < WINDOW_MS).slice(-50);
        const due = !get().muted && now > get().snoozedUntil && stamps.length >= THRESHOLD;
        set({ stamps, visible: get().visible || due });
      },
      close: (mute) =>
        set({
          visible: false,
          snoozedUntil: Date.now() + SNOOZE_MS,
          ...(mute && { muted: true }),
        }),
    }),
    {
      name: "kasette.signature-nudge",
      skipHydration: true,
      // The window itself is never persisted: a reload starts closed.
      partialize: (s) => ({ stamps: s.stamps, muted: s.muted, snoozedUntil: s.snoozedUntil }),
    },
  ),
);

/** Called by the wallet right before Kastle opens its signing window. */
export const noteKastleSignature = () => useSignatureNudge.getState().note();
