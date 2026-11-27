"use client";

/**
 * Listening time per day and per track, for the user-centric payout. Only
 * full listening under a valid pass is recorded (previews carry no money).
 * Kept in the browser; later, signed listening reports sent per period.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DAY_MS } from "@/config/constants";
import { getTrackViewSync } from "@/lib/api/catalogIndex";

const KEEP_DAYS = 120;
export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** day (YYYY-MM-DD) → trackId → seconds */
export type ListeningLog = Record<string, Record<string, number>>;

/** Seconds per track between two dates (inclusive days). */
export function listeningBetween(log: ListeningLog, start: number, end: number): Record<string, number> {
  const from = dayKey(start);
  const to = dayKey(end);
  const out: Record<string, number> = {};
  for (const [d, tracks] of Object.entries(log)) {
    if (d < from || d > to) continue;
    for (const [id, s] of Object.entries(tracks)) out[id] = (out[id] ?? 0) + s;
  }
  return out;
}

/** Seconds per track over the whole log. */
export function listeningTotals(log: ListeningLog): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tracks of Object.values(log)) for (const [id, s] of Object.entries(tracks)) out[id] = (out[id] ?? 0) + s;
  return out;
}

type ListeningState = {
  log: ListeningLog;
  add: (trackId: string, seconds: number, at: number) => void;
  clear: () => void;
};

export const useListening = create<ListeningState>()(
  persist(
    (set, get) => ({
      log: {},
      add: (trackId, seconds, at) => {
        if (seconds <= 0) return;
        const day = dayKey(at);
        const oldest = dayKey(at - KEEP_DAYS * DAY_MS);
        const log: ListeningLog = {};
        for (const [d, tracks] of Object.entries(get().log)) if (d >= oldest) log[d] = tracks;
        log[day] = { ...log[day], [trackId]: (log[day]?.[trackId] ?? 0) + seconds };
        set({ log });
      },
      clear: () => set({ log: {} }),
    }),
    {
      name: "kasette.listening",
      skipHydration: true,
      partialize: (s) => ({ log: s.log }),
      // Drop listening of tracks and episodes no longer in the catalogue
      // (e.g. the removed generated catalogue), and days left empty. Community
      // tracks (release:…) are kept: the shared catalogue loads after this runs.
      merge: (persisted, current) => {
        const log: ListeningLog = {};
        for (const [day, tracks] of Object.entries((persisted as Partial<ListeningState> | undefined)?.log ?? {})) {
          const kept = Object.fromEntries(Object.entries(tracks).filter(([id, s]) => (id.startsWith("release:") || getTrackViewSync(id)) && s > 0));
          if (Object.keys(kept).length) log[day] = kept;
        }
        return { ...current, log };
      },
      // Write the cleaned log back right away.
      onRehydrateStorage: () => () => useListening.setState({}),
    },
  ),
);
