import type { KaspaAddress, Tier } from "@/lib/kaspa/types";
import type { PodcastEpisode, PodcastShow } from "./podcast";

/** Parameters of a generated cover, plus the real artwork when there is one. */
export type CoverArt = {
  hue: number;
  pattern: "grid" | "rings" | "wave" | "bars" | "noise" | "orbit";
  /** Real artwork (free catalogue), drawn over the generated cover. */
  image?: string;
  /** Page the artwork comes from, for the credit. */
  source?: string;
};

/** Style used by the synthesizer that stands in for real audio files. */
export type SynthStyle = "ambient" | "techno" | "synthwave" | "dub" | "glitch";

export type Genre = {
  id: string;
  label: string;
};

export type Artist = {
  id: string;
  name: string;
  bio: string;
  country: string;
  genres: string[];
  followers: number;
  verified: boolean;
  /** Where revenue is paid. */
  wallet: KaspaAddress;
  cover: CoverArt;
  /** Free-licensed creator who is not registered on Kasette: where the work comes from. */
  external?: ExternalSource;
};

export type ExternalSource = { source: string; url: string };

/** Licence and credit of a free-licensed work, shown wherever it plays. */
export type Credit = {
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  /** Ready-to-display attribution line (required by CC BY). */
  attribution: string;
};

export type Album = {
  id: string;
  title: string;
  artistId: string;
  /** "excerpt": only part of a longer release was imported (free catalogue). */
  kind: "album" | "ep" | "single" | "excerpt";
  year: number;
  cover: CoverArt;
  trackIds: string[];
  /** For an excerpt: number of tracks of the original release. */
  originalTracks?: number;
  /** For an excerpt: page of the original release. */
  originalUrl?: string;
  /** Lyrics document hosted on the nodes, when the artist provided one. */
  lyricsUrl?: string;
};

export type Track = {
  id: string;
  /** Podcast episodes go through the same player as music (see catalogIndex). */
  kind?: "music" | "episode";
  /** Real audio file (free-licensed catalogue); otherwise the synthesizer plays. */
  audioSrc?: string;
  /** The file at `audioSrc` is encrypted; the player asks the key gateway for its key. */
  encrypted?: boolean;
  /** Lyrics of this track, hosted on the nodes (plain text). */
  lyricsUrl?: string;
  /** Offered free by the artist: whole track without a subscription, in standard quality. */
  free?: boolean;
  /** Lighter copies of a better master (MP3 320, FLAC 16-bit), encrypted like it when `encrypted`. */
  standardSrc?: string;
  hifiSrc?: string;
  /** Integrated loudness, LUFS, for the optional volume normalisation. */
  loudness?: number;
  credit?: Credit;
  title: string;
  artistId: string;
  albumId: string;
  genre: string;
  /** Seconds. */
  duration: number;
  bpm: number;
  /** Minimum subscription tier needed to play the whole track. */
  requiredTier: Tier;
  /** Best master available: the stream quality is min(pass tier, maxQuality). */
  maxQuality: Tier;
  /** ISO date. */
  releasedAt: string;
  plays: number;
  /** Content identifier of the audio file on IPFS (fictional in the mock). */
  cid: string;
  synth: { seed: number; style: SynthStyle };
};

export type Playlist = {
  id: string;
  /** In English; translations, when written, under `l10n` (see lib/i18n/content.ts). */
  title: string;
  description: string;
  l10n?: Partial<Record<string, { title?: string; description?: string }>>;
  curator: string;
  featured: boolean;
  cover: CoverArt;
  trackIds: string[];
};

/** Track with its artist and album resolved, as most views need them. */
export type TrackView = Track & { artist: Artist; album: Album };

export type QualityFilter = Tier | "ALL";

export type SearchQuery = {
  q?: string;
  genre?: string;
  artistId?: string;
  quality?: QualityFilter;
};

export type SearchResults = {
  tracks: TrackView[];
  artists: Artist[];
  albums: Album[];
  /** Podcasts match the text only (genre, artist and quality filters are for music). */
  shows: PodcastShow[];
  episodes: PodcastEpisode[];
};
