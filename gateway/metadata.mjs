/**
 * Metadata from a music link, for the studio's "import from a link" field.
 * No audio is ever downloaded: only titles, artists, covers and durations.
 *
 * Providers, in the order the studio offers them:
 *  - Spotify (needs SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET; without them,
 *    the public oEmbed gives the title and the cover only);
 *  - Deezer (public API, no key);
 *  - SoundCloud (oEmbed, listed after Deezer);
 *  - YouTube (oEmbed, last).
 *
 * Only known provider hosts are fetched: a pasted URL is never used as an
 * arbitrary server-side request.
 */

const UA = "KasetteBot/1.0 (+https://kasette.app)";
const TIMEOUT = 8000;

export class MetadataError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const get = async (url, init = {}) => {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new MetadataError(res.status === 404 ? 404 : 502, `Réponse ${res.status} de la plateforme.`);
  return res.json();
};

/** { provider, type, id } or null. Only https links on known hosts. */
export function detectProvider(input) {
  let u;
  try {
    u = new URL(String(input ?? "").trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname;

  if (host === "open.spotify.com" || host === "spotify.com") {
    const m = path.match(/^\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]{16,})/i);
    if (m) return { provider: "spotify", type: m[1].toLowerCase(), id: m[2] };
  }
  if (host === "deezer.com" || host === "www.deezer.com") {
    const m = path.match(/^(?:\/[a-z]{2})?\/(track|album)\/(\d+)/i);
    if (m) return { provider: "deezer", type: m[1].toLowerCase(), id: m[2] };
  }
  if (host === "youtu.be") {
    const id = path.slice(1).split("/")[0];
    if (/^[A-Za-z0-9_-]{6,}$/.test(id)) return { provider: "youtube", type: "video", id, url: `https://www.youtube.com/watch?v=${id}` };
  }
  if (host === "youtube.com" || host === "music.youtube.com" || host === "m.youtube.com") {
    if (path === "/watch") {
      const id = u.searchParams.get("v") ?? "";
      if (/^[A-Za-z0-9_-]{6,}$/.test(id)) return { provider: "youtube", type: "video", id, url: `https://www.youtube.com/watch?v=${id}` };
    }
    const m = path.match(/^\/(shorts|embed)\/([A-Za-z0-9_-]{6,})/);
    if (m) return { provider: "youtube", type: "video", id: m[2], url: `https://www.youtube.com/watch?v=${m[2]}` };
  }
  if (host === "soundcloud.com" || host === "m.soundcloud.com") {
    // SoundCloud needs the canonical URL, not a profile-only link.
    if (path.split("/").filter(Boolean).length >= 2) return { provider: "soundcloud", type: "track", url: `https://soundcloud.com${path.replace(/\/+$/, "")}` };
  }
  return null;
}

// ---------- Spotify ----------
let spotifyToken = { value: "", expiresAt: 0 };
async function spotifyAccessToken(env) {
  const id = env.SPOTIFY_CLIENT_ID ?? "";
  const secret = env.SPOTIFY_CLIENT_SECRET ?? "";
  if (!id || !secret) return null;
  if (spotifyToken.value && spotifyToken.expiresAt > Date.now() + 30_000) return spotifyToken.value;
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new MetadataError(502, "Spotify a refusé les identifiants de la passerelle.");
  const j = await res.json();
  spotifyToken = { value: j.access_token, expiresAt: Date.now() + Number(j.expires_in ?? 3600) * 1000 };
  return spotifyToken.value;
}

async function spotifyPartial({ type, id }) {
  const canonical = `https://open.spotify.com/${type}/${id}`;
  const j = await get(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`);
  return {
    provider: "spotify",
    type,
    url: canonical,
    title: String(j.title ?? "").trim(),
    artist: "",
    cover: j.thumbnail_url ?? "",
    partial: true,
  };
}

async function spotifyFull(env, { type, id }) {
  const token = await spotifyAccessToken(env);
  if (!token) return spotifyPartial({ type, id });
  const auth = { Authorization: `Bearer ${token}` };
  if (type === "track") {
    const t = await get(`https://api.spotify.com/v1/tracks/${id}`, { headers: auth });
    return {
      provider: "spotify",
      type,
      url: t.external_urls?.spotify ?? `https://open.spotify.com/track/${id}`,
      title: String(t.name ?? "").trim(),
      artist: (t.artists ?? []).map((a) => a.name).join(", "),
      album: t.album?.name ?? "",
      duration: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined,
      cover: t.album?.images?.[0]?.url ?? "",
    };
  }
  if (type === "album") {
    const a = await get(`https://api.spotify.com/v1/albums/${id}`, { headers: auth });
    return {
      provider: "spotify",
      type,
      url: a.external_urls?.spotify ?? `https://open.spotify.com/album/${id}`,
      title: String(a.name ?? "").trim(),
      artist: (a.artists ?? []).map((x) => x.name).join(", "),
      album: a.name ?? "",
      duration: (a.tracks?.items ?? []).reduce((n, t) => n + (t.duration_ms ?? 0), 0) / 1000 || undefined,
      cover: a.images?.[0]?.url ?? "",
    };
  }
  // Playlist: no single artist/duration to promise; keep it partial.
  return spotifyPartial({ type, id });
}

// ---------- Deezer ----------
async function deezerMetadata({ type, id }) {
  const j = await get(`https://api.deezer.com/${type}/${id}`);
  if (!j || j.error) throw new MetadataError(404, "Ce lien Deezer ne correspond à aucun contenu.");
  if (type === "track") {
    return {
      provider: "deezer",
      type,
      url: j.link ?? `https://www.deezer.com/track/${id}`,
      title: String(j.title ?? "").trim(),
      artist: j.artist?.name ?? "",
      album: j.album?.title ?? "",
      duration: Number(j.duration) || undefined,
      cover: j.album?.cover_xl ?? j.album?.cover_big ?? j.album?.cover ?? "",
    };
  }
  return {
    provider: "deezer",
    type,
    url: j.link ?? `https://www.deezer.com/album/${id}`,
    title: String(j.title ?? "").trim(),
    artist: j.artist?.name ?? "",
    album: j.title ?? "",
    duration: Number(j.duration) || undefined,
    cover: j.cover_xl ?? j.cover_big ?? j.cover ?? "",
  };
}

// ---------- oEmbed: SoundCloud, YouTube ----------
async function soundcloudMetadata({ url }) {
  const j = await get(`https://soundcloud.com/oembed?url=${encodeURIComponent(url)}&format=json`);
  const raw = String(j.title ?? "").trim();
  // SoundCloud titles are usually "Title by Artist".
  const by = raw.match(/^(.+?)\s+by\s+(.+)$/i);
  return {
    provider: "soundcloud",
    type: "track",
    url,
    title: by ? by[1] : raw,
    artist: by ? by[2] : String(j.author_name ?? ""),
    cover: j.thumbnail_url ?? "",
  };
}

async function youtubeMetadata({ url }) {
  const j = await get(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
  return {
    provider: "youtube",
    type: "video",
    url,
    title: String(j.title ?? "").trim(),
    artist: String(j.author_name ?? ""),
    cover: j.thumbnail_url ?? "",
  };
}

// ---------- cache ----------
const cache = new Map();
const TTL = 60 * 60 * 1000;
const MAX = 500;

/** Normalized metadata for a pasted link (no audio is fetched). */
export async function fetchMetadata(input, env = process.env) {
  const raw = String(input ?? "").trim();
  if (raw.length > 2000) throw new MetadataError(400, "Lien trop long.");
  const known = detectProvider(raw);
  if (!known) throw new MetadataError(400, "Lien non reconnu. Colle un lien Spotify, Deezer, SoundCloud ou YouTube.");
  const key = `${known.provider}:${known.id ?? known.url}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  let value;
  if (known.provider === "spotify") value = await spotifyFull(env, known);
  else if (known.provider === "deezer") value = await deezerMetadata(known);
  else if (known.provider === "soundcloud") value = await soundcloudMetadata(known);
  else value = await youtubeMetadata(known);
  if (cache.size >= MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expiresAt: Date.now() + TTL });
  return value;
}

export const PROVIDERS = ["spotify", "deezer", "soundcloud", "youtube"];
