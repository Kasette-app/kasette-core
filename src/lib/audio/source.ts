/**
 * Resolves a track to a playable URL.
 *
 * In order: the file pinned on IPFS (FluxDrive, `<gateway>/ipfs/<cid>`,
 * CIDs in src/data/ipfs-audio.json), the local copy (npm run audio:fetch),
 * then the synthesizer (in time slices, see `renderTrackAsync`). A few
 * results are kept in an LRU cache.
 *
 * Access control stays client-side: a pinned file is public to whoever has
 * its CID. Premium variants need a gateway that checks the pass (phase 8).
 */
import { getOffline, offlineId, saveOffline } from "./offline";
import { mediaUrl } from "@/lib/gateway/client";
import { nodeStatuses } from "@/lib/gateway/nodes";
import type { Copy } from "./copies";
import { decryptedUrl, encryptedFile, trackKey } from "./encryptedSource";
import { encryptedMeta, prepareStream, streamingReady, streamUrl } from "./stream";
import { IPFS_GATEWAYS } from "@/config/constants";
import ipfsAudio from "@/data/ipfs-audio.json";
import type { Tier } from "@/lib/kaspa/types";
import type { Track } from "@/types/catalog";
import { encodeWav, renderTrackAsync } from "./synth";
import { tr } from "@/lib/i18n";
import { MOBILE } from "@/lib/device";

/** Decrypted tracks kept in memory: fewer on a phone, where a backgrounded tab holding too much is ended first. */
const CACHE_SIZE = MOBILE ? 3 : 6;
/** A gateway slower than this to answer is skipped for the local copy. */
const GATEWAY_TIMEOUT_MS = 4_000;

const CIDS: Record<string, string> = ipfsAudio;

/**
 * Gateway URLs of a pinned file: an `ipfs://<cid>` link (community releases),
 * or a local copy whose CID is known (none if not pinned).
 */
export function ipfsUrls(audioSrc: string | undefined): string[] {
  const cid = audioSrc?.startsWith("ipfs://") ? audioSrc.slice(7).replace(/\/.*$/, "") : audioSrc && CIDS[audioSrc.split("/").pop()!];
  return cid ? IPFS_GATEWAYS.map((g) => `${g}/ipfs/${cid}`) : [];
}

/** Whether `url` answers a HEAD request in time. */
const reachable = (url: string, timeoutMs?: number) =>
  fetch(url, { method: "HEAD", signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined }).then(
    (res) => res.ok,
    () => false,
  );
const cache = new Map<string, Promise<string>>();
/** URLs already resolved, readable at once (continuous play must not wait, see AudioEngine). */
const ready = new Map<string, string>();

/** The copy a listener of `quality` gets: theirs when the artist's master is better. */
export const copyFor = (track: Track, quality: Tier | null): Copy | undefined =>
  quality === "STANDARD" && track.standardSrc ? "standard" : quality === "LOSSLESS" && track.hifiSrc ? "hifi" : undefined;

/**
 * Keeps a published track for offline listening, in the quality the
 * listener plays: the file as stored (encrypted for music) and its key.
 */
export async function keepOffline(track: Track, quality: Tier | null, until: number): Promise<void> {
  const copy = copyFor(track, quality);
  const local = copy === "standard" ? track.standardSrc : copy === "hifi" ? track.hifiSrc : track.audioSrc;
  if (!local || !/^https?:\/\//.test(local)) throw new Error(tr("err.thisTrackCanT"));
  const base = { id: offlineId(track.id, copy), title: track.title, artist: track.artistId, until, savedAt: Date.now() };
  if (track.encrypted) {
    const { file, key } = await encryptedFile(track.id, local, copy);
    await saveOffline({ ...base, file, key });
  } else {
    const res = await fetch(mediaUrl(local));
    if (!res.ok) throw new Error(`Fichier introuvable (${res.status}).`);
    await saveOffline({ ...base, file: await res.arrayBuffer() });
  }
}

export function resolveAudioUrl(track: Track, quality: Tier | null): Promise<string> {
  const copy = copyFor(track, quality);
  const id = copy ? `${track.id}#${copy}` : track.id;
  const hit = cache.get(id);
  if (hit) {
    cache.delete(id);
    cache.set(id, hit); // LRU: mark as recently used
    return hit;
  }
  const synthesize = () =>
    renderTrackAsync({
      seed: track.synth.seed,
      style: track.synth.style,
      bpm: track.bpm,
      duration: track.duration,
    }).then((samples) => URL.createObjectURL(encodeWav(samples)));
  // Free-licensed catalogue: IPFS, then the local copy, then the synthesizer.
  const local = copy === "standard" ? track.standardSrc : copy === "hifi" ? track.hifiSrc : track.audioSrc;
  const url = (async () => {
    // Phase 8: an encrypted file is fetched and decrypted here, never played as is.
    if (track.encrypted && local) {
      // A node's link may use its public name (noeud5.kasette.app): read it
      // through the node itself, as the free catalogue does (mediaUrl), once
      // the nodes and their storage addresses are known.
      await nodeStatuses().catch(() => []);
      const source = ipfsUrls(local)[0] ?? (/^https?:\/\//.test(local) ? mediaUrl(local) : local);
      // A podcast episode is streamed by chunks through the service worker:
      // it decrypts only the ranges the player asks for, so a long episode
      // never has to be fully downloaded and held in memory.
      if (track.kind === "episode" && streamingReady()) {
        try {
          const header = await encryptedMeta(source);
          const key = await trackKey(track.id);
          await prepareStream(track.id, { url: source, key, mime: "audio/mpeg", header });
          return streamUrl(track.id);
        } catch {
          // No worker, a wrong key or a node refusing ranges: whole-file path.
        }
      }
      return decryptedUrl(track.id, source, copy);
    }
    for (const gateway of ipfsUrls(local)) if (await reachable(gateway, GATEWAY_TIMEOUT_MS)) return gateway;
    // A community release may point to any https file (kept offline, it plays from here).
    const saved = local && /^https?:\/\//.test(local) ? await getOffline(offlineId(track.id, copy ?? undefined)) : null;
    if (saved) return URL.createObjectURL(new Blob([saved.file]));
    if (local && /^https?:\/\//.test(local)) return mediaUrl(local);
    if (local && (await reachable(local))) return local;
    return synthesize();
  })();
  url.then(
    (u) => cache.get(id) === url && ready.set(id, u),
    () => cache.delete(id),
  );
  cache.set(id, url);
  if (cache.size > CACHE_SIZE) {
    const [oldest, oldUrl] = cache.entries().next().value!;
    cache.delete(oldest);
    ready.delete(oldest);
    oldUrl.then((u) => u.startsWith("blob:") && URL.revokeObjectURL(u), () => {});
  }
  return url;
}

/**
 * A file for `track` right now, without waiting: the one already resolved,
 * else, for a plain (not encrypted) file on a node, its node address. Used
 * when one track ends and the next must start at once (locked phones).
 */
export function readyAudioUrl(track: Track, quality: Tier | null): string | undefined {
  const copy = copyFor(track, quality);
  const hit = ready.get(copy ? `${track.id}#${copy}` : track.id);
  if (hit) return hit;
  if (track.encrypted) return undefined;
  const local = copy === "standard" ? track.standardSrc : copy === "hifi" ? track.hifiSrc : track.audioSrc;
  return local && /^https?:\/\//.test(local) ? mediaUrl(local) : undefined;
}

/** Warms the cache for the next track in the queue. */
export function prefetchAudio(track: Track | undefined, quality: Tier | null = null) {
  if (track) void resolveAudioUrl(track, quality).catch(() => {});
}
