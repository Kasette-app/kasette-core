/**
 * Synchronous, in-memory access to the catalogue (free-licensed recordings). Used where data must be
 * available immediately (player, stores). Pages go through the async
 * `catalogApi` instead, which is what a real metadata API would replace.
 */
import genresJson from "@/data/genres.json";
import playlistsJson from "@/data/playlists.json";
import freeJson from "@/data/free-catalog.json";
import nodeAudioJson from "@/data/node-audio.json";
import type { Album, Artist, Credit, Genre, Playlist, SynthStyle, Track, TrackView } from "@/types/catalog";
import type { PodcastEpisode, PodcastShow } from "@/types/podcast";

// ── Free-licensed catalogue (real audio in public/audio, see free-audio.json) ──
type FreeLicense = keyof typeof freeJson.licenses;
const freeCredit = (title: string, author: string, source: string, license: string, sourceUrl: string): Credit => {
  const lic = freeJson.licenses[license as FreeLicense];
  return {
    license: lic.label,
    licenseUrl: lic.url,
    sourceUrl,
    attribution: `« ${title} » — ${author} (${source}) · ${lic.label}`,
  };
};
/** Synth fallback (audio file missing): the closest of its five styles. */
const SYNTH_STYLES: SynthStyle[] = ["ambient", "techno", "synthwave", "dub", "glitch"];
const SYNTH_FOR_GENRE: Record<string, SynthStyle> = {
  "hip-hop": "dub",
  soul: "dub",
  rock: "techno",
  electro: "techno",
  pop: "synthwave",
};
const synthStyleOf = (genre: string): SynthStyle =>
  SYNTH_STYLES.includes(genre as SynthStyle) ? (genre as SynthStyle) : (SYNTH_FOR_GENRE[genre] ?? "ambient");
/**
 * Copies of the free audio kept by the Kasette nodes (file name → link, see
 * /outils/audio). Played from there when present; else the local copy.
 */
const nodeAudio: Record<string, string> = nodeAudioJson;
const onNodes = (src: string) => nodeAudio[src.split("/").pop()!] ?? src;
const freeArtists = freeJson.artists as Artist[];
const freeTracks: Track[] = freeJson.tracks.map((t) => {
  const artist = freeArtists.find((a) => a.id === t.artistId)!;
  return {
    id: t.id,
    title: t.title,
    artistId: t.artistId,
    albumId: t.albumId,
    genre: t.genre,
    duration: t.duration,
    bpm: 90,
    requiredTier: "STANDARD",
    // MP3 files: 320 kbps at best.
    maxQuality: "STANDARD",
    // Date the track arrived on Kasette.
    releasedAt: t.addedAt,
    plays: 0,
    cid: "",
    synth: { seed: t.seed, style: synthStyleOf(t.genre) },
    audioSrc: onNodes(t.audioSrc),
    credit: freeCredit(t.title, artist.name, artist.external?.source ?? "", t.license, t.sourceUrl),
  };
});

/**
 * The free-licensed selection (audio on the Kasette nodes, see node-audio.json).
 * NEXT_PUBLIC_KASETTE_DEMO=off hides it: only releases published on Kasette show.
 */
export const DEMO = process.env.NEXT_PUBLIC_KASETTE_DEMO !== "off";

// The catalogue is made only of real, free-licensed recordings.
export const artists = DEMO ? freeArtists : [];
export const albums = DEMO ? (freeJson.albums as Album[]) : [];
export const tracks = DEMO ? freeTracks : [];
export const playlists = DEMO ? (playlistsJson as Playlist[]) : [];
/** Only genres that have tracks. */
export const genres = (genresJson as Genre[]).filter((g) => tracks.some((t) => t.genre === g.id));
// Podcasts: only those published on Kasette (the LibriVox readings were removed on 18 Nov. 2026).
export const shows: PodcastShow[] = [];
export const episodes: PodcastEpisode[] = [];

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));

const artistMap = byId(artists);
const albumMap = byId(albums);
const trackMap = byId(tracks);
const playlistMap = byId(playlists);
const showMap = byId(shows);
const episodeMap = byId(episodes);

/** Podcasts published by hosts on Kasette (registered on chain, loaded by store/communityStore). */
const communityShows = new Map<string, PodcastShow>();
const communityEpisodes = new Map<string, PodcastEpisode>();
export function setCommunityPodcasts(s: PodcastShow[], e: PodcastEpisode[]) {
  communityShows.clear();
  communityEpisodes.clear();
  for (const x of s) communityShows.set(x.id, x);
  for (const x of e) communityEpisodes.set(x.id, x);
}
/** Every show and episode: Kasette's hosts first, then the free-licensed ones. */
export const allShows = () => [...communityShows.values(), ...shows];
/** Episodes listed to everyone: a scheduled one waits for its date. */
export const allEpisodes = () => allEpisodesWithScheduled().filter((e) => !e.scheduledFor || e.scheduledFor <= new Date().toISOString());
/** Every episode, scheduled ones included: for their host, in the studio. */
export const allEpisodesWithScheduled = () => [...communityEpisodes.values(), ...episodes];

export const getShowSync = (id: string) => showMap.get(id) ?? communityShows.get(id);
export const getEpisodeSync = (id: string) => episodeMap.get(id) ?? communityEpisodes.get(id);
export const episodesOfShow = (showId: string) =>
  allEpisodes()
    .filter((e) => e.showId === showId)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

/**
 * A podcast episode seen as a track, so the player, queue and favourites work
 * unchanged: the show stands in for both the artist and the album. Like
 * music, an episode needs a subscription (Standard) to be heard in full.
 */
export function episodeAsTrackView(ep: PodcastEpisode): TrackView | undefined {
  const show = getShowSync(ep.showId);
  if (!show) return undefined;
  const artist: Artist = {
    id: show.id,
    name: show.title,
    bio: show.description,
    country: "",
    genres: [],
    followers: 0,
    verified: false,
    wallet: "",
    cover: show.cover,
    external: show.external,
  };
  const album: Album = {
    id: show.id,
    title: show.title,
    artistId: show.id,
    kind: "album",
    year: Number(ep.publishedAt.slice(0, 4)),
    cover: show.cover,
    trackIds: [],
  };
  return {
    id: ep.id,
    kind: "episode",
    title: ep.title,
    artistId: show.id,
    albumId: show.id,
    genre: "podcast",
    duration: ep.duration,
    bpm: show.bpm,
    requiredTier: "STANDARD",
    maxQuality: "STANDARD",
    releasedAt: ep.publishedAt,
    plays: 0,
    cid: "",
    synth: { seed: ep.seed, style: show.style },
    audioSrc: ep.audioSrc,
    credit: ep.credit,
    ...(ep.free && { free: true }),
    ...(ep.encrypted && { encrypted: true }),
    artist,
    album,
  };
}

/** Catalogue artist, or the artist of a community release (`release:<txid>`). */
export const getArtistSync = (id: string) => artistMap.get(id) ?? [...communityMap.values()].find((t) => t.artistId === id || t.albumId === id)?.artist;
export const getAlbumSync = (id: string) => albumMap.get(id) ?? [...communityMap.values()].find((t) => t.albumId === id)?.album;
export const getPlaylistSync = (id: string) => playlistMap.get(id);

/**
 * Community tracks: releases published from the studio and registered on
 * chain (shared catalogue, loaded at run time by store/communityStore).
 */
const communityMap = new Map<string, TrackView>();
export function setCommunityTracks(views: TrackView[]) {
  communityMap.clear();
  for (const v of views) communityMap.set(v.id, v);
}
/** Music published on Kasette (podcast episodes have their own page). */
export const communityTracks = () => [...communityMap.values()].filter((t) => t.kind !== "episode");

export function getTrackViewSync(id: string): TrackView | undefined {
  const community = communityMap.get(id);
  if (community) return community;
  const episode = episodeMap.get(id);
  if (episode) return episodeAsTrackView(episode);
  const track = trackMap.get(id);
  if (!track) return undefined;
  const artist = artistMap.get(track.artistId);
  const album = albumMap.get(track.albumId);
  if (!artist || !album) return undefined;
  return { ...track, artist, album };
}

export function getTrackViewsSync(ids: string[]): TrackView[] {
  return ids.map(getTrackViewSync).filter((t): t is TrackView => Boolean(t));
}

export const genreLabel = (id: string) => genres.find((g) => g.id === id)?.label ?? id;
