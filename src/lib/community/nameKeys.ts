/**
 * How names are compared (pseudonyms, artist names), with no other import so
 * that scripts/build-reserved-names.mjs can use the very same rules.
 */

/**
 * The form two names are compared in: case, accents, spaces and punctuation
 * ignored ("Dreamtim", "dream tim" and "DréamTim" are the same name).
 */
export const nameKey = (name: string): string =>
  String(name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** Words added to pass for someone: removed before comparing with a reserved name. */
const DISGUISE = new Set(["the", "official", "officiel", "officielle", "oficial", "offiziell", "real", "vrai", "vraie", "music", "musique", "musica", "tv", "fan", "fans", "fanpage", "page", "le", "la", "les", "records", "prod", "beats", "hq", "vevo", "xx"]);

/** Shorter names only match exactly: « Dave » or « Sia » stay usable inside other names. */
export const LOOKALIKE_MIN = 5;

/** A name without its disguise words and trailing digits, in nameKey form. */
export function lookalikeKey(name: string): string {
  const words = String(name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const kept = words.filter((w) => !DISGUISE.has(w));
  return (kept.length ? kept : words)
    .join("")
    .replace(/\d+$/, "")
    .replace(/(official|officiel|music|musique|tv|vevo|fan|fans)$/, "")
    .replace(/^(the|real|vrai)/, "");
}

/**
 * A short fingerprint of a key (cyrb53, base 36). The site only ships the
 * fingerprints of the reserved names, never the names: it recognises
 * « Drake » without listing who is reserved.
 */
export function hashKey(key: string, seed = 0x6b61): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
