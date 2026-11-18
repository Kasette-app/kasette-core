import type { CoverArt, Credit, ExternalSource, SynthStyle } from "./catalog";

export type PodcastCategory = "Musique" | "Tech" | "Culture" | "Histoire";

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
};
