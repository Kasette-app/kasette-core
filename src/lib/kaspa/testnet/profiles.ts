/**
 * Public profiles on chain (lib/community/publicProfiles.ts): pseudonym, a
 * small photo, the presentation and where to find the artist, written by the
 * account itself (or its built-in wallet), read from the same histories as
 * comments and messages.
 */
import { MAX_BIO, MAX_NAME, type ProfileBackground, type ProfileRoom, cleanRoom, type ProfileLink, type ProfilePost, cleanBackground, cleanLinks } from "@/lib/community/publicProfiles";
import { authoredPayloads, postPayload } from "./comments";
import { tr } from "@/lib/i18n";

const PROFILE = "kasette:profile:1:";

export type ProfileDraft = {
  name?: string;
  photo?: string;
  /** The presentation shown at the top of the artist's page. */
  bio?: string;
  /** Four https links at most, travel with the same post. */
  links?: ProfileLink[];
  /** The page's background, a motif and a hue. */
  background?: ProfileBackground;
  /** Show the public badges on the profile (off unless chosen). */
  showBadges?: boolean;
  /** Seasons won, shown with the badges. */
  seasons?: string[];
  /** K7 in the listening room (off unless chosen). */
  room?: ProfileRoom;
};

export function publishProfile(draft: ProfileDraft): Promise<string> {
  // Never trust the shape of what reaches the chain: a half-updated page can
  // send an older form of this call.
  const name = String(draft?.name ?? "").trim().slice(0, MAX_NAME);
  if (!name) return Promise.reject(new Error(tr("err.usernameMissingReloadThe")));
  const bio = typeof draft?.bio === "string" ? draft.bio.trim().slice(0, MAX_BIO) : "";
  const links = cleanLinks(draft?.links);
  const background = cleanBackground(draft?.background);
  return postPayload(
    PROFILE +
      JSON.stringify({
        n: name,
        ...(draft?.photo && { p: draft.photo }),
        ...(bio && { b: bio }),
        // Compact pairs: a label and its address, in the same transaction.
        ...(links.length > 0 && { l: links.map((l): [string, string] => [l.label, l.url]) }),
        ...(background && { g: background.url ? { u: background.url, p: background.pattern, h: background.hue } : [background.pattern, background.hue] }),
        ...(cleanRoom(draft?.room) && { k: [cleanRoom(draft?.room)!.level, cleanRoom(draft?.room)!.genre] }),
        ...(draft?.showBadges && { s: 1, ...(draft.seasons?.length && { z: draft.seasons.filter((x) => /^Sd{1,3}$/.test(x)).slice(0, 50) }) }),
      }),
  );
}

export async function listProfiles(wallets: string[]): Promise<ProfilePost[]> {
  const out: ProfilePost[] = [];
  for (const { txId, from, at, text } of await authoredPayloads(wallets)) {
    if (!text.startsWith(PROFILE)) continue;
    try {
      const j = JSON.parse(text.slice(PROFILE.length)) as {
        n?: string;
        p?: string;
        b?: string;
        l?: [string, string][];
        g?: [string, number] | { u?: string; p?: string; h?: number };
        s?: number;
        z?: string[];
        k?: [number, string];
      };
      if (!j.n) continue;
      const links = cleanLinks((j.l ?? []).map(([label, url]) => ({ label, url })));
      const background = cleanBackground(
        Array.isArray(j.g) ? { pattern: j.g[0], hue: j.g[1] } : j.g ? { pattern: j.g.p, hue: j.g.h, url: j.g.u } : undefined,
      );
      out.push({
        wallet: from,
        name: j.n,
        ...(j.p && { photo: j.p }),
        ...(j.b && { bio: j.b }),
        ...(links.length > 0 && { links }),
        ...(background && { background }),
        ...(j.s === 1 && { showBadges: true, seasons: Array.isArray(j.z) ? j.z.filter((x) => typeof x === "string" && /^Sd{1,3}$/.test(x)).slice(0, 50) : [] }),
        ...(Array.isArray(j.k) && cleanRoom({ level: j.k[0], genre: j.k[1] }) && { room: cleanRoom({ level: j.k[0], genre: j.k[1] }) }),
        at,
        txId,
      });
    } catch {}
  }
  return out;
}
