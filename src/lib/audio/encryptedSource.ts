/**
 * Playing an encrypted track (roadmap, phase 8): get its key (the artist's
 * own keys first, otherwise the key gateway), fetch the encrypted file,
 * decrypt it in the browser and hand the player a local URL. Seeking then
 * works as for any file.
 */
import { requestKey } from "@/lib/gateway/client";
import { useStudio } from "@/store/studioStore";
import { decryptAudio } from "./encryption";
import { type Copy, copyKey } from "./copies";
import { getOffline, offlineId } from "./offline";

/** `release:<txId>:<index>` → its release key and track index. */
export function parseTrackId(trackId: string): { release: string; index: number } | null {
  const m = /^(release:[0-9a-f]+):(\d+)$/.exec(trackId);
  return m ? { release: m[1]!, index: Number(m[2]) } : null;
}

/** The artist's own key for this track, when it is one of their releases. */
function ownKey(release: string, index: number): string | null {
  const txId = release.slice("release:".length);
  const r = useStudio.getState().releases.find((x) => x.registryTxId === txId);
  const track = r?.tracks[index];
  return (track && r?.trackKeys?.[track.id]) ?? null;
}

export async function trackKey(trackId: string): Promise<string> {
  const ref = parseTrackId(trackId);
  if (!ref) throw new Error("Morceau chiffré inconnu.");
  return ownKey(ref.release, ref.index) ?? requestKey(ref.release, ref.index);
}

/** Decrypts the encrypted file at `url` (the master, or one of its copies) into a playable local URL. */
export async function decryptedUrl(trackId: string, url: string, copy?: Copy): Promise<string> {
  // Kept for offline listening: no network, no key request.
  const saved = await getOffline(offlineId(trackId, copy));
  if (saved?.key) return URL.createObjectURL(new Blob([(await decryptAudio(new Uint8Array(saved.file), saved.key)) as Uint8Array<ArrayBuffer>]));
  const { file, key } = await encryptedFile(trackId, url, copy);
  const plain = await decryptAudio(new Uint8Array(file), key);
  return URL.createObjectURL(new Blob([plain as Uint8Array<ArrayBuffer>]));
}

/**
 * What a listener is told when a release's audio link does not lead to a file:
 * the artist may have given a page (Suno, YouTube, Bandcamp…) instead of the
 * audio itself, or the file's server may refuse the browser.
 */
export const AUDIO_LINK_BROKEN =
  "Le lien audio de ce titre ne mène pas à un fichier lisible. L'artiste doit publier à nouveau avec un lien direct vers le fichier audio.";

/**
 * Nothing answered at all: the common case is a node that is down or whose
 * public address stopped working, not a bad link. Saying "the artist must
 * republish" then sends everyone looking in the wrong place.
 */
export const AUDIO_UNREACHABLE =
  "Le fichier audio n'a pas pu être joint : le nœud qui l'héberge est peut-être hors ligne. Réessaie dans un instant.";

/** Fetches the file, saying plainly when the link does not lead to one. */
async function fetchFile(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    // Nothing came back: network refusal, CORS, or a page instead of a file.
    throw new Error(AUDIO_UNREACHABLE);
  }
  if (!res.ok) throw new Error(`${AUDIO_LINK_BROKEN} (serveur : ${res.status})`);
  return res;
}

/** The encrypted file and the key that opens it (what offline listening keeps). */
export async function encryptedFile(trackId: string, url: string, copy?: Copy): Promise<{ file: ArrayBuffer; key: string }> {
  const [master, res] = await Promise.all([trackKey(trackId), fetchFile(url)]);
  const key = copy ? await copyKey(master, copy) : master;
  return { file: await res.arrayBuffer(), key };
}
