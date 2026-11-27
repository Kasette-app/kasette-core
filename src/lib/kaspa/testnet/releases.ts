/**
 * Release registry (roadmap, phase 7): when an artist publishes a release
 * from the studio, a transaction to the treasury records who is paid for it
 * and how (`kasette:release:1:{json}`): title, revenue split, ISRCs and the
 * reference of its ownership proof.
 *
 * Its payout key is `release:<transaction id>`. Listening statements will
 * name it once published releases are playable by others (shared catalogue,
 * IPFS); the treasury already knows whom to pay.
 *
 * Proof, checked again by whoever reads the registry: none for an original
 * release; a DNS record still holding the code (domain); or an approved
 * review on chain (profile).
 */
import type { Split } from "./reviews";
import { TREASURY_ADDRESS } from "./statements";
import { clearApiCache, fullTransactions } from "./chain";
import { kastleSendError, requireKastle } from "./kastle";
import { isAddress } from "../address";

const PREFIX = "kasette:release:1:";
/** Signed by the release's own account: a later title, genre, or hidden from the catalogue. */
const EDIT = "kasette:releaseedit:1:";
const SOMPI = 20_000_000;

/**
 * Ownership proof of an imported release. "profile" is either an older
 * request reviewed by the committee (`reviewTxId`), or, since 17 Nov 2026,
 * a declaration published at once: the profile and the code in its bio,
 * checked by the committee only if the release is reported.
 */
export type ReleaseProof =
  | { method: "domain"; domain: string; code: string }
  | { method: "profile"; reviewTxId: string }
  | { method: "profile"; profileUrl: string; code: string };

/** A track of a registered release; `url` is its public audio (ipfs://<cid> or https://…). */
/** `encrypted`: the file at `url` is encrypted (lib/audio/encryption.ts); its key comes from the key gateway. */
/** `standardUrl` / `hifiUrl`: lighter copies (MP3 320, FLAC 16-bit) of a better master, whose quality is `quality`. */
/**
 * Links a release may carry: IPFS, https, or http on this machine (the local
 * Sia test node, http://127.0.0.1:8080, answers only there).
 */
export const PUBLIC_AUDIO_RE = /^(ipfs:\/\/[a-z0-9]+|https:\/\/\S+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\S+)$/i;

export type RegisteredTrack = {
  title: string;
  duration: number;
  isrc?: string;
  url?: string;
  encrypted?: boolean;
  standardUrl?: string;
  hifiUrl?: string;
  quality?: string;
  /** Integrated loudness of the master, LUFS (lib/audio/loudness.ts). */
  loudness?: number;
  /** Lyrics of this track, hosted on the nodes (plain text). */
  lyricsUrl?: string;
};

export type RegisteredRelease = {
  txId: string;
  /** Payout key used by statements: `release:<txId>`. */
  key: string;
  from: string;
  at: number;
  title: string;
  /** Artist names as shown in the catalogue. */
  artists: string[];
  genre?: string;
  requiredTier?: string;
  tracks: RegisteredTrack[];
  splits: Split[];
  isrcs: string[];
  proof?: ReleaseProof;
  /** A podcast episode rather than music: its show, and what the episode is about. */
  podcast?: Podcast;
  /** The artist's own cover image, hosted on the nodes (`cv`); none: a generated cover. */
  cover?: string;
  /** Lyrics document hosted on the nodes (`ly`), plain text, one per release. */
  lyricsUrl?: string;
  /** Podcast episode transcript hosted on the nodes (`tx`), plain text. */
  transcriptUrl?: string;
  /** False when the artist hid it: the chain keeps it, the catalogue no longer shows it. */
  visible?: boolean;
  /**
   * The artist offers this release for free: no subscription needed to hear it
   * whole (in standard quality), and its listens are not paid. Signed at
   * registration, like the rest.
   */
  free?: boolean;
};

/**
 * Podcast episodes go through the same registry and the same rules as music: a
 * subscription to hear them whole (30-second preview otherwise), and the
 * host's split is paid by the listens, like an artist's.
 */
export type Podcast = {
  show: string;
  category: string;
  about: string;
  episode: string;
  /** Transcript of the episode, hosted on the nodes (plain text). */
  transcriptUrl?: string;
  /** Video of the episode (MP4), when it has one; the track's link is its audio. */
  video?: string;
  /** "derived" (own key, audio present) or "episode": the video is sealed and streamed. */
  videoEncrypted?: "derived" | "episode";
  /** Show details: language (ISO 639-1), frequency, tags. */
  language?: string;
  frequency?: string;
  showTags?: string[];
  /** Episode details. */
  season?: number;
  chapters?: { start: number; title: string }[];
  tags?: string[];
  /** Listed from this time on (ms): a scheduled episode. */
  publishAt?: number;
};

/**
 * Optional podcast details, kept short in the payload: l language, q frequency,
 * st show tags, s season, c chapters [start, title], tg tags, pa publishing
 * time (ms). The transcript is the release's own (`tx`). Absent from older registrations. The
 * show's cover is the release's own (`cv`), as for music.
 */
type PodcastExtra = {
  l?: string;
  q?: string;
  st?: string[];
  s?: number;
  c?: [number, string][];
  tg?: string[];
  pa?: number;
};

const tagList = (tags: unknown, max: number) =>
  Array.isArray(tags)
    ? tags
        .filter((x): x is string => typeof x === "string" && x.trim() !== "")
        .map((x) => x.trim().slice(0, 30))
        .slice(0, max)
    : [];

export function podcastExtra(p: Podcast): PodcastExtra | null {
  const x: PodcastExtra = {
    ...(p.language && { l: p.language.slice(0, 5) }),
    ...(p.frequency && { q: p.frequency.slice(0, 10) }),
    ...(p.showTags?.length && { st: tagList(p.showTags, 8) }),
    ...(p.season && p.season > 0 && { s: Math.min(999, Math.round(p.season)) }),
    ...(p.chapters?.length && {
      c: p.chapters.slice(0, 40).map((c) => [Math.max(0, Math.round(c.start)), c.title.slice(0, 80)] as [number, string]),
    }),
    ...(p.tags?.length && { tg: tagList(p.tags, 8) }),
    ...(p.publishAt && { pa: Math.round(p.publishAt) }),
  };
  return Object.keys(x).length ? x : null;
}

export function readPodcastExtra(x: PodcastExtra | undefined, publicUrl: (u: string) => string | undefined): Partial<Podcast> {
  if (!x || typeof x !== "object") return {};
  const chapters = Array.isArray(x.c)
    ? x.c
        .filter((c) => Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "string")
        .map(([start, title]) => ({ start: Math.max(0, start), title: title.slice(0, 80) }))
        .sort((a, b) => a.start - b.start)
        .slice(0, 40)
    : [];
  const showTags = tagList(x.st, 8);
  const tags = tagList(x.tg, 8);
  return {
    ...(typeof x.l === "string" && /^[a-z]{2}$/.test(x.l) && { language: x.l }),
    ...(typeof x.q === "string" && { frequency: x.q }),
    ...(showTags.length && { showTags }),
    ...(typeof x.s === "number" && x.s > 0 && { season: Math.round(x.s) }),
    ...(chapters.length && { chapters }),
    ...(tags.length && { tags }),
    ...(typeof x.pa === "number" && x.pa > 0 && { publishAt: x.pa }),
  };
}

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
};

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}

/** Artist side: registers a release being published; returns the transaction id (its payout key). */
export async function registerRelease(r: {
  title: string;
  artists: string[];
  genre?: string;
  requiredTier?: string;
  tracks: RegisteredTrack[];
  splits: Split[];
  isrcs: string[];
  proof?: ReleaseProof;
  podcast?: Podcast;
  /** Offered for free by the artist: no subscription needed, no payout on its listens. */
  free?: boolean;
  /** Link of the cover image sent to the nodes. */
  cover?: string;
  /** Link of the lyrics text sent to the nodes, per track index (plain UTF-8). */
  lyricsUrls?: Record<string, string>;
  /** Link of the podcast episode transcript sent to the nodes (plain UTF-8). */
  transcriptUrl?: string;
}): Promise<string> {
  const body = JSON.stringify({
    t: r.title.slice(0, 120),
    a: r.artists.slice(0, 5),
    g: r.genre,
    rt: r.requiredTier,
    ...(r.free && { f: 1 }),
    ...(r.cover && { cv: r.cover }),
    ...(r.lyricsUrls && Object.keys(r.lyricsUrls).length > 0 && { ly: r.lyricsUrls }),
    ...(r.transcriptUrl && { tx: r.transcriptUrl }),
    tr: r.tracks
      .slice(0, 40)
      .map((t) => [
        t.title.slice(0, 120),
        Math.round(t.duration),
        t.isrc ?? "",
        t.url ?? "",
        ...(t.standardUrl || t.hifiUrl || t.quality || t.loudness !== undefined
          ? [
              t.encrypted ? 1 : 0,
              t.standardUrl ?? "",
              t.quality ?? "",
              ...(t.hifiUrl || t.loudness !== undefined ? [t.hifiUrl ?? ""] : []),
              ...(t.loudness !== undefined ? [Math.round(t.loudness * 10) / 10] : []),
            ]
          : t.encrypted
            ? [1]
            : []),
      ]),
    sp: r.splits.map((s) => [s.address, s.percent]),
    is: r.isrcs.slice(0, 40),
    ...(r.proof?.method === "domain" && { pd: [r.proof.domain, r.proof.code] }),
    ...(r.proof?.method === "profile" && ("reviewTxId" in r.proof ? { pr: r.proof.reviewTxId } : { pp: [r.proof.profileUrl, r.proof.code] })),
    ...(r.podcast && {
      k: "ep",
      sh: [r.podcast.show.slice(0, 120), r.podcast.category.slice(0, 30), r.podcast.about.slice(0, 600)],
      ed: r.podcast.episode.slice(0, 1000),
      ...(r.podcast.video && { vd: r.podcast.video }),
      ...(r.podcast.videoEncrypted && { vx: r.podcast.videoEncrypted === "derived" ? 1 : 2 }),
      ...(podcastExtra(r.podcast) && { px: podcastExtra(r.podcast) }),
    }),
  });
  try {
    const txId = await requireKastle().sendKaspa(TREASURY_ADDRESS, SOMPI, {
      payload: toHex(PREFIX + body),
    });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/**
 * Artist side: changes a release already registered — title, genre, or hiding
 * it from the catalogue. Only its own account may do it; readers keep the
 * latest edit. Hiding leaves the payout split and the statements untouched.
 */
export async function editRelease(
  releaseTxId: string,
  patch: { title?: string; genre?: string; visible?: boolean; cover?: string; lyricsUrls?: Record<string, string>; transcriptUrl?: string },
): Promise<string> {
  const body = JSON.stringify({
    r: releaseTxId,
    ...(patch.title !== undefined && { t: patch.title.trim().slice(0, 120) }),
    ...(patch.genre !== undefined && { g: patch.genre.trim().slice(0, 40) }),
    ...(patch.visible !== undefined && { v: patch.visible ? 1 : 0 }),
    ...(patch.cover !== undefined && { cv: patch.cover }),
    ...(patch.lyricsUrls && Object.keys(patch.lyricsUrls).length > 0 && { ly: patch.lyricsUrls }),
    ...(patch.transcriptUrl !== undefined && { tx: patch.transcriptUrl }),
  });
  try {
    const txId = await requireKastle().sendKaspa(TREASURY_ADDRESS, SOMPI, { payload: toHex(EDIT + body) });
    clearApiCache();
    return txId;
  } catch (e) {
    throw kastleSendError(e);
  }
}

/** Every release registered with the treasury. */
/**
 * Releases registered before this date are left out (NEXT_PUBLIC_KASETTE_RELEASES_SINCE,
 * ISO date): a fresh start after the tests. The chain keeps them, the site
 * no longer shows them.
 */
const RELEASES_SINCE = Date.parse(process.env.NEXT_PUBLIC_KASETTE_RELEASES_SINCE ?? "") || 0;

export async function listReleases(): Promise<RegisteredRelease[]> {
  const out: RegisteredRelease[] = [];
  const edits = new Map<string, { at: number; from: string; t?: string; g?: string; v?: number; cv?: string; ly?: Record<string, string>; tx?: string }>();
  // Only what a release needs, kept a minute: the catalogue no longer waits
  // for every transaction field on each page.
  const txs = await fullTransactions<ApiTx>(TREASURY_ADDRESS, {
    fields: ["transaction_id", "payload", "is_accepted", "block_time", "accepting_block_time", "inputs"],
    ttlMs: 60_000,
  });
  for (const tx of txs) {
    const t = text(tx.payload);
    const from = tx.inputs?.[0]?.previous_outpoint_address;
    if (!tx.is_accepted || !t || !from) continue;

    // A signed edit applies over the registration, whichever came first.
    if (t.startsWith(EDIT)) {
      try {
        const j = JSON.parse(t.slice(EDIT.length)) as { r?: string; t?: string; g?: string; v?: number; cv?: string; ly?: Record<string, string>; tx?: string };
        if (!j.r || !/^[0-9a-f]{64}$/.test(j.r)) continue;
        const at = tx.accepting_block_time ?? tx.block_time ?? 0;
        const prev = edits.get(j.r);
        // Each edit changes only what it names: a newer one adds to the older
        // ones from the same account (a new cover keeps an earlier new title).
        if (!prev || prev.from !== from) edits.set(j.r, { at, from, ...j });
        else if (at >= prev.at) edits.set(j.r, { ...prev, ...j, at, from });
        else edits.set(j.r, { ...j, ...prev });
      } catch {}
      continue;
    }
    if (!t.startsWith(PREFIX)) continue;
    if ((tx.accepting_block_time ?? tx.block_time ?? 0) < RELEASES_SINCE) continue;
    try {
      const j = JSON.parse(t.slice(PREFIX.length)) as {
        t?: string;
        a?: string[];
        g?: string;
        rt?: string;
        f?: number;
        tr?: [string, number, string, string, number?, string?, string?, string?, number?][];
        sp?: [string, number][];
        is?: string[];
        pd?: [string, string];
        pr?: string;
        pp?: [string, string];
        k?: string;
        sh?: [string, string, string];
        ed?: string;
        vd?: string;
        vx?: number;
        cv?: string;
        px?: PodcastExtra;
        ly?: string | Record<string, string>;
        tx?: string;
      };
      const publicUrl = (u: string) => (PUBLIC_AUDIO_RE.test(u) ? u : undefined);
      const splits = (j.sp ?? [])
        .filter(([a, p]) => isAddress(a) && p > 0)
        .map(([address, percent]) => ({ address, percent }));
      if (!splits.length || Math.round(splits.reduce((s, x) => s + x.percent, 0)) !== 100) continue;
      const proof: ReleaseProof | undefined = j.pd
        ? { method: "domain", domain: j.pd[0], code: j.pd[1] }
        : j.pr
          ? { method: "profile", reviewTxId: j.pr }
          : Array.isArray(j.pp) && typeof j.pp[0] === "string" && typeof j.pp[1] === "string"
            ? { method: "profile", profileUrl: j.pp[0].slice(0, 300), code: j.pp[1].slice(0, 80) }
            : undefined;
      out.push({
        txId: tx.transaction_id,
        key: `release:${tx.transaction_id}`,
        from,
        at: tx.accepting_block_time ?? tx.block_time ?? 0,
        title: j.t ?? "",
        artists: j.a ?? [],
        genre: j.g,
        requiredTier: j.rt,
        tracks: (j.tr ?? []).map(([title, duration, isrc, url, enc, std, quality, hifi, lufs], i) => {
          const lyricsUrl =
            typeof j.ly === "string"
              ? undefined
              : j.ly && typeof j.ly[String(i)] === "string"
                ? publicUrl(j.ly[String(i)]!)
                : undefined;
          return {
            title,
            duration: Number(duration) || 0,
            isrc: isrc || undefined,
            url: publicUrl(url),
            ...(enc === 1 && { encrypted: true }),
            ...(std && publicUrl(std) && { standardUrl: publicUrl(std) }),
            ...(hifi && publicUrl(hifi) && { hifiUrl: publicUrl(hifi) }),
            ...(typeof lufs === "number" && lufs > -70 && lufs < 10 && { loudness: lufs }),
            ...(quality && { quality }),
            ...(lyricsUrl && { lyricsUrl }),
          };
        }),
        splits,
        isrcs: j.is ?? [],
        proof,
        ...(j.f === 1 && { free: true }),
        ...(j.cv && publicUrl(j.cv) && { cover: publicUrl(j.cv) }),
        ...(j.ly && typeof j.ly === "string" && publicUrl(j.ly) && { lyricsUrl: publicUrl(j.ly) }),
        ...(j.tx && publicUrl(j.tx) && { transcriptUrl: publicUrl(j.tx) }),
        ...(j.k === "ep" &&
          j.sh?.[0] && {
            podcast: {
              show: j.sh[0],
              category: j.sh[1] ?? "",
              about: j.sh[2] ?? "",
              episode: j.ed ?? "",
              ...(j.tx && publicUrl(j.tx) && { transcriptUrl: publicUrl(j.tx) }),
              ...(j.vd && publicUrl(j.vd) && { video: publicUrl(j.vd) }),
              ...((j.vx === 1 || j.vx === 2) && { videoEncrypted: j.vx === 1 ? ("derived" as const) : ("episode" as const) }),
              ...readPodcastExtra(j.px, publicUrl),
            },
          }),
      });
    } catch {}
  }
  // The artist's own edits win over the registration, and payouts keep working:
  // a hidden release stays in this list, only the catalogue leaves it out.
  for (const r of out) {
    const e = edits.get(r.txId);
    if (!e || e.from !== r.from) continue;
    if (e.t) r.title = e.t.slice(0, 120);
    if (e.g) r.genre = e.g;
    if (e.v !== undefined) r.visible = e.v !== 0;
    if (e.cv && PUBLIC_AUDIO_RE.test(e.cv)) r.cover = e.cv;
    if (e.ly) {
      for (const [i, url] of Object.entries(e.ly)) {
        const track = r.tracks[Number(i)];
        if (track && typeof url === "string" && PUBLIC_AUDIO_RE.test(url)) track.lyricsUrl = url;
      }
    }
    if (e.tx && PUBLIC_AUDIO_RE.test(e.tx)) {
      r.transcriptUrl = e.tx;
      if (r.podcast) r.podcast.transcriptUrl = e.tx;
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
