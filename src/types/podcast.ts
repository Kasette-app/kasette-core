import type { CoverArt, Credit, ExternalSource, SynthStyle } from "./catalog";

/**
 * Podcast universes. "Tech" and "Histoire" are the first categories: kept so
 * that shows registered with them still read, no longer offered in the studio.
 */
export type PodcastCategory =
  | "Musique"
  | "Vie d'artiste"
  | "Création"
  | "Culture"
  | "Histoires"
  | "Interviews"
  | "Fiction sonore"
  | "Débats"
  | "Intimité"
  | "Voyage"
  | "Tech"
  | "Histoire";

/** The universes offered to hosts, in display order. */
export const PODCAST_UNIVERSES: PodcastCategory[] = [
  "Musique",
  "Vie d'artiste",
  "Création",
  "Culture",
  "Histoires",
  "Interviews",
  "Fiction sonore",
  "Débats",
  "Intimité",
  "Voyage",
];

/** How often a show comes out: said honestly, never a streak to keep. */
export type PodcastFrequency = "weekly" | "biweekly" | "monthly" | "free";

/** A chapter of an episode: where it starts (seconds) and its title. */
export type Chapter = { start: number; title: string };

export type PodcastShow = {
  id: string;
  title: string;
  host: string;
  /** When the host is an artist of the catalogue. */
  hostArtistId?: string;
  category: PodcastCategory;
  description: string;
  cover: CoverArt;
  /** Synthesizer style/tempo standing in for the episodes' audio. */
  style: SynthStyle;
  bpm: number;
  external?: ExternalSource;
  /** Language of the show, ISO 639-1 ("fr", "en"…). */
  language?: string;
  frequency?: PodcastFrequency;
  tags?: string[];
};

export type PodcastEpisode = {
  id: string;
  showId: string;
  number: number;
  title: string;
  description: string;
  /** Seconds. */
  duration: number;
  /** ISO date. */
  publishedAt: string;
  seed: number;
  audioSrc?: string;
  /** Video of the episode (MP4), for video podcasts. */
  videoSrc?: string;
  /** The video at ideoSrc is sealed: the player streams it through the service worker. */
  videoEncrypted?: "derived" | "episode";
  credit?: Credit;
  /** Offered free by the host: whole episode without a subscription, standard quality. */
  free?: boolean;
  /** The file at `audioSrc` is encrypted; its key comes from the key gateway. */
  encrypted?: boolean;
  season?: number;
  chapters?: Chapter[];
  tags?: string[];
  /** Transcript of the episode, hosted on the nodes (plain text). */
  transcriptUrl?: string;
  /**
   * Scheduled: registered now, listed from this ISO date on. Before it, only
   * its host sees it in the studio.
   */
  scheduledFor?: string;
};
