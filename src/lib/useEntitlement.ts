"use client";

import { entitlementFor, type Entitlement } from "@/lib/access/entitlement";
import { useFreeListenFor } from "@/store/freeListenStore";
import { useNow } from "@/lib/useNow";
import { useSession } from "@/store/sessionStore";
import type { Track } from "@/types/catalog";

/** What the current user can do with `track`, kept in sync with the session. */
export function useEntitlement(track: Pick<Track, "requiredTier" | "maxQuality" | "kind" | "id"> | undefined): Entitlement | undefined {
  const pass = useSession((s) => s.pass);
  const now = useNow();
  const freeListen = useFreeListenFor(track?.id);
  return track ? entitlementFor(track, pass, now, freeListen) : undefined;
}
