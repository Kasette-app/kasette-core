/**
 * Kasette City: the square where listeners' K7s meet, and each one's room.
 *
 * A browser opens a WebSocket on /town and first proves its account:
 *   { t: "hello", message: "kasette:town:1:<time>", signature, publicKey }
 * (checked by server.mjs like every signed request). After that the node
 * trusts the connection: nothing else is signed.
 *
 * Kept on disk (town.json): each account's K7 (name, colours, hat), its two
 * rooms (the first one in `rooms`, the apartment's second in `rooms2`; each with
 * theme, furniture, music), friendships, each room's guestbook (the last words
 * visitors left; `guestbooks` for the first room, `guestbooks2` for the second),
 * each account's gift inbox (the last presents friends sent), each apartment's
 * co-hosts (friends allowed to redecorate both of its rooms) and the reports a
 * K7 filed against another (capped, never shown to anyone). Kept in memory only,
 * and gone when people leave: who is where, positions, emotes, what is said, who
 * listens along, a room's DJ mode and its rounds, and a multiplayer blind test.
 *
 * This file is the rules alone (no socket, no disk), shared with its tests.
 * The room's floor plan is the site's too (src/lib/town/world.ts, 9 × 9 since
 * the Habbo-like lot A): the node checks the room it is sent (bounds,
 * footprints, overlaps, caps), and a room saved on the old 7 × 7 plan is still
 * valid — see cleanRoom. src/lib/town/room9.test.ts compares both catalogues.
 */

/** Floor tiles per side. */
export const PLAZA_N = 10;
export const ROOM_N = 9;
/** The old room's side: a room saved then is a 7 × 7 corner of the 9 × 9 plan. */
export const ROOM_LEGACY_N = 7;
/**
 * Les trois plans de logement (docs/PLANS.md) : le carré de toujours, un
 * rectangle large et un studio. Le serveur n'en garde que ce qui valide une
 * pièce — la surface, les arrivées — et le plan carré est le défaut : une
 * pièce enregistrée avant les plans s'ouvre à l'identique.
 * src/lib/town/plans.ts en est le miroir côté site (comparé par plans.test.ts).
 */
export const PLAN_DEFS = {
  carre9: { w: 9, h: 9, spawn: [[1, 7], [1, 8], [2, 8]] },
  large12x6: { w: 12, h: 6, spawn: [[1, 3], [1, 4], [2, 4]] },
  studio7: { w: 7, h: 7, spawn: [[1, 5], [1, 6], [2, 6]] },
};
export const PLAN_IDS = ["carre9", "large12x6", "studio7"];
export const DEFAULT_PLAN = "carre9";
/** Where a K7 appears; the site's tests check these tiles are free. */
export const PLAZA_SPAWN = [[9, 9], [8, 9], [9, 8], [7, 9], [9, 7], [8, 8]];
/** Three worn tiles in front of the room's door, in the new front band (j ≥ 7). */
export const ROOM_SPAWN = [[1, 7], [1, 8], [2, 8]];
export const PLAZA_MAX = 40;
export const ROOM_MAX = 12;
/** A room's caps: pieces in all, copies of one kind, wall objects (the site's ROOM_*_MAX). */
export const ROOM_ITEMS_MAX = 24;
export const ROOM_STOCK_MAX = 3;
export const ROOM_WALL_MAX = 8;
/**
 * The square pieces with four orientations (the site's ROTATION4, lot C): their
 * `r` may be 0–3, everything else stays at the two faces of the old schema.
 */
export const ROTATION4 = ["armchair", "pouf", "lamp", "turntable", "plant", "crate"];
/**
 * The allowed object-on-object pairs (the site's STACK_PAIRS, lot C): a top is
 * set on a support by index (`on`) and a free slot, inherits the support's
 * position and orientation, and takes no floor tile of its own. The node
 * rejects any other pair, any chain (a support set on a support) and any slot
 * overflow. ITEM_SPECS' `slots` and `surface` mirror the site's frames.
 */
export const STACK_PAIRS = [
  { top: "lamp", on: "table" },
  { top: "plant", on: "crate" },
  { top: "turntable", on: "tableLong" },
];
export const ITEM_SLOTS = { table: 1, tableLong: 2, crate: 1 };

export const SHELLS = 8;
export const PATTERNS = ["plain", "stripes", "dots", "checker", "plaid", "holo"];
export const HEADS = ["none", "beanie", "cap", "bucket", "beret", "headband", "flowers", "cowboy", "crown", "halo"];
export const EMOTES = ["hello", "dance", "heart", "surprise", "sleep", "laugh"];
/**
 * What a K7 is doing where it stands ("" = just standing). Lot B gives every
 * piece two verbs (the site's Action in world.ts, `act`/`act2` below): most of
 * the newer ones render as a plain standing pose with the piece's lift, like
 * "watch"/"drink"/"jump" already did.
 */
export const ACTIONS = [
  "",
  "sit",
  "dance",
  "jump",
  "watch",
  "sing",
  "drink",
  "sleep",
  "rest",
  "lounge",
  "lean",
  "write",
  "read",
  "tidy",
  "search",
  "on",
  "off",
  "lay",
  "groom",
  "water",
  "admire",
  "play",
  "spin",
  "strum",
  "loud",
];
export const THEMES = ["kaspa", "lofi", "y2k", "retro"];
/** Un thème d'avant les quatre du site : on le ramène sur le plus proche. */
export const THEME_ALIAS = { neon: "y2k", jungle: "kaspa", space: "retro" };
/** The lot B catalogue: twenty-three pieces (the site's ITEM_KINDS, docs/K7-HABBO-ROOM.md). */
export const ITEMS = [
  "bed",
  "armchair",
  "sofa",
  "pouf",
  "table",
  "tableLong",
  "shelf",
  "crate",
  "lamp",
  "neon",
  "rug",
  "mat",
  "rugPattern",
  "poster",
  "mirror",
  "garland",
  "cassette",
  "plant",
  "plantTall",
  "speaker",
  "jukebox",
  "turntable",
  "guitar",
];
/** The seven pieces of the old 7 × 7 plan: a legacy room may only hold those, once each. */
export const LEGACY_ITEMS = ["bed", "plant", "poster", "speaker", "armchair", "rug", "jukebox"];
/**
 * What a piece takes, for the node's bounds and overlap checks. It mirrors the
 * site's FURNITURE (src/lib/town/world.ts): `w × d` at r = 0, swapped at an odd
 * r (`r` 0–3 for the ROTATION4 squares, 0–1 for the rest); `wall` is a wall
 * object's width in columns instead of a floor footprint; `flat` is a rug or a
 * runner (walkable, lies under the furniture); `slots`/`surface` make a support
 * others may be set on (STACK_PAIRS); `act`, `lift` and `seat` are kept so the
 * parity test can compare the two tables.
 */
export const ITEM_SPECS = {
  bed: { w: 1, d: 2, act: "sleep", act2: "rest", lift: 6, seat: true },
  armchair: { w: 1, d: 1, act: "sit", act2: "lounge", lift: 6, seat: true },
  sofa: { w: 2, d: 1, act: "sit", act2: "lounge", lift: 5, seat: true },
  pouf: { w: 1, d: 1, act: "sit", act2: "lounge", lift: 9, seat: true },
  table: { w: 2, d: 1, act: "lean", act2: "write", lift: 0, slots: 1, surface: 12 },
  tableLong: { w: 3, d: 1, act: "lean", act2: "write", lift: 0, slots: 2, surface: 12 },
  shelf: { w: 1, d: 2, act: "read", act2: "tidy", lift: 0 },
  crate: { w: 1, d: 1, act: "search", act2: "sit", lift: 0, slots: 1, surface: 13 },
  lamp: { w: 1, d: 1, act: "on", act2: "off", lift: 0 },
  neon: { w: 1, d: 1, wall: 1, act: "on", act2: "off", lift: 0 },
  rug: { w: 3, d: 2, act: "lay", act2: "dance", lift: 0, flat: true },
  mat: { w: 2, d: 1, act: "lay", act2: "dance", lift: 0, flat: true },
  rugPattern: { w: 3, d: 2, act: "lay", act2: "dance", lift: 0, flat: true },
  poster: { w: 1, d: 1, wall: 1, act: "watch", act2: "read", lift: 0 },
  mirror: { w: 1, d: 1, wall: 2, act: "watch", act2: "groom", lift: 0 },
  garland: { w: 1, d: 1, wall: 4, act: "on", act2: "off", lift: 0 },
  cassette: { w: 1, d: 1, wall: 2, act: "watch", act2: "read", lift: 0 },
  plant: { w: 1, d: 1, act: "water", act2: "admire", lift: 0 },
  plantTall: { w: 1, d: 1, act: "water", act2: "admire", lift: 0 },
  speaker: { w: 1, d: 1, act: "dance", act2: "loud", lift: 0 },
  jukebox: { w: 1, d: 1, act: "play", act2: "dance", lift: 0 },
  turntable: { w: 1, d: 1, act: "play", act2: "spin", lift: 0 },
  guitar: { w: 1, d: 1, act: "sing", act2: "strum", lift: 0 },
};
/** The three pieces whose state (on/off) is kept on the room item itself (the site's LIGHT_KINDS). */
export const LIGHT_KINDS = ["lamp", "neon", "garland"];
export const NAME_MAX = 16;
export const SAY_MAX = 80;
export const MUSIC_MAX = 30;
export const FRIENDS_MAX = 200;
/** A room's guestbook keeps its last entries (the oldest make room for the newest). */
export const GUEST_MAX = 20;
export const GUEST_TEXT_MAX = 140;
/** At least 10 seconds between two guestbook messages from the same window. */
export const GUEST_DELAY = 10_000;
/**
 * The gifts one may send a friend, by code (same catalogue as
 * src/lib/town/shop.ts, where each one has its XP price). A received gift is a
 * small keepsake in an inbox: no XP ever moves between accounts.
 */
export const GIFTS = ["flower", "heart", "star"];
/** A gift inbox keeps its last presents (the oldest make room for the newest). */
export const GIFT_MAX = 30;
/** A room has at most this many co-hosts. */
export const COHOST_MAX = 3;
/**
 * Musical reactions: a short bubble above the K7, gone after a moment (same
 * codes as the site, components/town/TownTag.tsx). A window waits REACT_DELAY
 * between two of them: they are a party trick, not a way to flood the room.
 */
export const REACTIONS = ["fire", "vibe", "chill", "wow", "heart", "clap"];
export const REACT_DELAY = 700;
/** Deux déplacements plus rapprochés que ça sont ignorés : le clavier envoie
 *  toutes les 160 ms, un client qui va plus vite est un client qui triche. */
export const MOVE_DELAY = 60;
/** The reasons a K7 may be reported for (short codes; the site shows the words). */
export const REPORT_REASONS = ["spam", "insult", "adult", "other"];
/** A town keeps its last reports: enough for the node's owner to see, not an archive. */
export const REPORT_MAX = 500;
/**
 * A room's DJ mode: a host (the room's owner or a co-host) offers two or three
 * tracks to the room, everyone there votes for one, and the host makes the
 * winner play (the room's music clock stays the only source of playback).
 */
export const DJ_OFFERS = 3;
export const DJ_VOTE_MS = 20_000;
/** The short list of past rounds a room sees. */
export const DJ_HISTORY_MAX = 5;
/** A window waits this long between two rounds it opens. */
export const DJ_OFFER_DELAY = 3_000;
/**
 * A multiplayer blind test, relayed by the node: the host's browser makes the
 * rounds (the node does not know the catalogue) and sends the answer with
 * each of them; the node keeps it secret, scores the answers and reveals it
 * only at the end of the round.
 */
export const BT_ROUNDS_MIN = 3;
export const BT_ROUNDS_MAX = 6;
export const BT_OPTIONS_MAX = 4;
export const BT_ANSWER_MS = 25_000;
/** The host cannot close a round this fast: time to read the question. */
export const BT_MIN_ROUND_MS = 1_500;
/** A window waits this long between two games it starts. */
export const BT_START_DELAY = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Words the node removes from what is said in Kasette City (chat and guestbooks).
 * Deliberately short and tame: it is a first filter, not a moderation policy.
 * A whole word is masked, so "class" never becomes "cl***".
 */
export const BANNED_WORDS = ["merde", "putain", "connard", "connasse", "salope", "enculé", "encule", "fdp", "ntm", "shit", "fuck", "fucking", "bitch", "asshole", "nazi", "pute"];

/** Letters of a word without accents or the usual number substitutions ("m3rde" → "merde"). */
const letters = (word) =>
  word
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[013457@$]/g, (c) => ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" })[c] ?? c);
/**
 * The same text with each forbidden whole word replaced by asterisks
 * ("putain" → "******"). Text only, no punctuation touched.
 */
export function maskBanned(s) {
  if (typeof s !== "string") return "";
  return s.replace(/[\p{L}\p{N}]+/gu, (word) => (BANNED_WORDS.includes(letters(word)) ? "*".repeat([...word].length) : word));
}

const ACCOUNT = /^kaspa(test)?:[a-z0-9]{61,63}$/;
export const isAccount = (s) => typeof s === "string" && ACCOUNT.test(s);

/** Text as shown to others: no control characters, single spaces, trimmed, at most `max` characters. */
export function cleanText(s, max) {
  if (typeof s !== "string") return "";
  return [...s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();
}

const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

/** A K7 as its owner dressed it, or null. */
export function cleanPet(p) {
  if (!p || typeof p !== "object") return null;
  const name = cleanText(p.name, NAME_MAX);
  const shell = int(p.shell, 0, SHELLS - 1);
  const level = int(p.level, 1, 4);
  if (!name || shell === null || level === null || !PATTERNS.includes(p.pattern) || !HEADS.includes(p.head)) return null;
  return { name, shell, pattern: p.pattern, head: p.head, level };
}

/** The character a listener controls: the only thing they choose to look like. */
export const ACTOR_SPECIES = ["humain", "blob", "felin", "robot", "fantome", "pousse", "oiseau", "poisson", "ours", "champignon"];
export const ACTOR_GENDERS = ["femme", "homme", "nonbinaire", "libre"];
export const ACTOR_SILHOUETTES = 5;
// Ces bornes doivent suivre lib/town/actor.ts à la lettre : une valeur acceptée
// par le créateur mais refusée ici ferait perdre le personnage à l'enregistrement.
export const ACTOR_HAIRS = 7;
export const ACTOR_OUTFITS = 5;
export const ACTOR_BUILDS = 4;
export const ACTOR_ACCESSORIES = 9;
export const ACTOR_SKINS = 6;
export const ACTOR_HAIR_COLOURS = 7;
export const ACTOR_TOPS = 6;
export const ACTOR_BOTTOMS = 5;
export const ACTOR_EYES = 5;

/** Always valid: the first visit's default, before anyone chooses. */
export const DEFAULT_CHARACTER = { species: "humain", silhouette: 1, hair: 0, outfit: 0, build: 1, colors: [0, 0, 0, 0, 0], accessory: 0, consent: 1 };

const pick = (v, n) => (Number.isInteger(v) && v >= 0 && v < n ? v : null);
/** Une valeur choisie dans une liste de chaînes (espèce, genre). */
const pickOne = (v, list) => (typeof v === "string" && list.includes(v) ? v : null);

/** A character as its owner dressed it, or null (db.mjs stores it as it comes). */
export function cleanCharacter(c) {
  if (!c || typeof c !== "object") return null;
  const silhouette = pick(c.silhouette, ACTOR_SILHOUETTES);
  const hair = pick(c.hair, ACTOR_HAIRS);
  const outfit = pick(c.outfit, ACTOR_OUTFITS);
  const build = pick(c.build, ACTOR_BUILDS);
  const accessory = pick(c.accessory, ACTOR_ACCESSORIES);
  const colours = Array.isArray(c.colors) ? c.colors : null;
  if (silhouette === null || hair === null || outfit === null || build === null || accessory === null || !colours) return null;
  const skin = pick(colours[0], ACTOR_SKINS);
  const hairColour = pick(colours[1], ACTOR_HAIR_COLOURS);
  const top = pick(colours[2], ACTOR_TOPS);
  const bottom = pick(colours[3], ACTOR_BOTTOMS);
  // La cinquième zone (les yeux) est facultative : un personnage d'avant n'en a
  // pas, et prend l'encre par défaut.
  const eyes = pick(colours[4] ?? 0, ACTOR_EYES);
  if (skin === null || hairColour === null || top === null || bottom === null || eyes === null) return null;
  // L'espèce est une chaîne ; absente (personnage d'avant), elle vaut l'humain.
  const species = pickOne(c.species, ACTOR_SPECIES) ?? "humain";
  return { species, silhouette, hair, outfit, build, colors: [skin, hairColour, top, bottom, eyes], accessory, consent: c.consent === 1 || c.consent === true ? 1 : 0 };
}

export const defaultRoom = () => ({
  v: 2,
  theme: "lofi",
  items: [
    { k: "bed", i: 6, j: 0, r: 1 },
    { k: "speaker", i: 3, j: 1 },
    { k: "rug", i: 2, j: 5 },
    { k: "plant", i: 8, j: 6 },
  ],
  music: null,
  since: 0,
});

/**
 * An account has two rooms (lot D, docs/K7-ROOM-APPARTEMENT.md): slot 0 is the
 * room every older client knows ("room:<owner>", kept byte for byte in
 * town.json's `rooms`), slot 1 is the apartment's second room ("room2:<owner>",
 * kept in `rooms2` with the same cleanRoom). A place is just a string the
 * presence, DJ, quiz and moderation already index by: making it distinct is
 * what isolates the two rooms.
 */
export const ROOM_SLOTS = 2;
/** The place string of a room: slot 0 keeps the pre-lot-D form, slot 1 gets "room2:". */
export const roomPlace = (owner, slot = 0) => (slot === 1 ? `room2:${owner}` : `room:${owner}`);
/** The second room of an account that never saved one: same theme, no furniture, no music. */
export const defaultRoom2 = (theme) => ({ v: 2, theme, items: [], music: null, since: 0 });

/** The floor tiles a spec takes at (i, j): an odd r turns the footprint a quarter turn. */
const footprint = (spec, i, j, r) => {
  const odd = r % 2 === 1;
  const w = odd ? spec.d : spec.w;
  const d = odd ? spec.w : spec.d;
  const out = [];
  for (let a = 0; a < w; a++) for (let b = 0; b < d; b++) out.push([i + a, j + b]);
  return out;
};

/** The most quarter turns a piece accepts: three for the ROTATION4 squares, one otherwise. */
const rotationMax = (k) => (ROTATION4.includes(k) ? 3 : 1);
/** The number of slots a support exposes (0 when the piece is not a support). */
const slotsOf = (k) => ITEM_SLOTS[k] ?? 0;
/** The allowed pair of a top set on a support, or undefined when that pair is not allowed. */
const stackPairOn = (top, on) => STACK_PAIRS.find((p) => p.top === top && p.on === on);
/**
 * A light's state, read off the item sent in (true only): a lamp, a neon sign
 * or a garland is the room's own furniture, so only cleanRoom (called from the
 * `room` message, already gated to the owner or a co-host — see `room(s, m)`)
 * ever writes it. Anything else (another kind, a non-boolean, false) carries
 * nothing: a room saved before this field existed, or any other piece, is off.
 */
const litOf = (k, it) => (LIGHT_KINDS.includes(k) && it?.lit === true ? { lit: true } : {});

/**
 * A room as its owner arranged it, or null. Two plans are accepted:
 *
 * - the current one (`v: 2`): the 9 × 9 floor, a footprint `w × d` turned by
 *   `r` (0–3 for the ROTATION4 squares, 0–1 for the rest), wall objects by
 *   side × column (the coordinate that is 0 names the wall), pieces set on a
 *   support (`on` = its index in the list, `slot`) — only the three
 *   STACK_PAIRS, no chain, no slot overflow — at most ROOM_ITEMS_MAX pieces,
 *   ROOM_STOCK_MAX of one kind, ROOM_WALL_MAX wall objects, no two floor pieces
 *   on a tile (a rug or a runner, `flat`, lies under the rest), no furniture on
 *   an arrival tile, no two wall objects on the same column;
 * - the legacy one (no `v`): the old 7 × 7 plan exactly as it was saved — the
 *   seven pieces of the old catalogue, one of each, one per tile, the poster
 *   on the left wall. It stays valid untouched: its tiles keep their place on
 *   the 9 × 9 floor and the new front band stays empty until it is redecorated.
 *   A legacy plan never holds a stacked piece (the field did not exist).
 */
export function cleanRoom(r) {
  const theme = THEME_ALIAS[r?.theme] ?? r?.theme;
  if (!r || typeof r !== "object" || !THEMES.includes(theme) || !Array.isArray(r.items)) return null;
  const v3 = r.v === 3;
  const v2 = r.v === 2;
  const legacy = r.v === undefined;
  if (!v2 && !v3 && !legacy) return null;
  // Le format v3 nomme son plan ; v2 et l'ancien format retombent sur le carré.
  const planId = v3 ? r.plan : DEFAULT_PLAN;
  const plan = PLAN_DEFS[planId];
  if (!legacy && !plan) return null;
  const itemsMax = legacy ? LEGACY_ITEMS.length : ROOM_ITEMS_MAX;
  if (r.items.length > itemsMax) return null;
  const w = legacy ? ROOM_LEGACY_N : plan.w;
  const h = legacy ? ROOM_LEGACY_N : plan.h;
  const spawn = legacy ? ROOM_SPAWN : plan.spawn;
  const stockMax = legacy ? 1 : ROOM_STOCK_MAX;
  const items = [];
  const perKind = new Map();
  const floorTiles = new Set();
  const wallSlots = new Set();
  /** support index → the slots already taken on it (one top per slot, no overflow). */
  const stackSlots = new Map();
  let wallCount = 0;
  for (const it of r.items) {
    const k = it?.k;
    const spec = ITEM_SPECS[k];
    if (!ITEMS.includes(k) || !spec) return null;
    if (it?.on !== undefined) {
      // A piece set on a support (lot C): only in the current plan, on a support
      // accepted before it (so `on` is a real, earlier index: no chain, no cycle).
      if (legacy) return null;
      const at = int(it.on, 0, items.length - 1);
      if (at === null) return null;
      const support = items[at];
      if (!support || support.on !== undefined) return null;
      const supSpec = ITEM_SPECS[support.k];
      if (!supSpec || supSpec.wall || supSpec.flat || spec.wall || spec.flat) return null;
      // The three tops are 1 × 1 pieces: one tile on the support's board.
      if (spec.w !== 1 || spec.d !== 1) return null;
      if (!stackPairOn(k, support.k)) return null;
      const slots = slotsOf(support.k);
      const slot = it.slot === undefined ? 0 : int(it.slot, 0, slots - 1);
      if (slot === null) return null;
      // Its orientation is its support's: an explicit one must agree.
      if (it.r !== undefined && it.r !== (support.r ?? 0)) return null;
      const i = int(it?.i, 0, w - 1);
      const j = int(it?.j, 0, h - 1);
      // Its position is relative to the support: same anchor, taken from the slot.
      if (i === null || j === null || i !== support.i || j !== support.j) return null;
      const count = (perKind.get(k) ?? 0) + 1;
      if (count > stockMax) return null;
      if (items.length >= itemsMax) return null;
      perKind.set(k, count);
      const used = stackSlots.get(at) ?? new Set();
      if (used.has(slot)) return null;
      used.add(slot);
      stackSlots.set(at, used);
      items.push({ k, i, j, on: at, slot });
      continue;
    }
    const count = (perKind.get(k) ?? 0) + 1;
    if (count > stockMax) return null;
    perKind.set(k, count);
    const i = int(it?.i, 0, w - 1);
    const j = int(it?.j, 0, h - 1);
    if (i === null || j === null) return null;
    if (legacy) {
      // The old 7 × 7 plan, exactly the rules it was saved with: only the old
      // catalogue, one of each; a rug lies under the rest and the poster hangs
      // on the left wall (neither is checked against the floor).
      if (!LEGACY_ITEMS.includes(k)) return null;
      if (k !== "rug" && k !== "poster") {
        if (floorTiles.has(`${i},${j}`) || ROOM_SPAWN.some(([a, b]) => a === i && b === j)) return null;
        floorTiles.add(`${i},${j}`);
      }
      items.push({ k, i, j });
      continue;
    }
    const rot = it?.r === undefined ? 0 : it.r;
    if (!Number.isInteger(rot) || rot < 0 || rot > rotationMax(k)) return null;
    if (spec.wall) {
      // A wall object: the coordinate that is 0 names the wall, the other one is its column.
      if (i !== 0 && j !== 0) return null;
      const side = i === 0 ? "left" : "back";
      const col = i === 0 ? j : i;
      if (col + spec.wall > (side === "left" ? h : w)) return null;
      for (let c = col; c < col + spec.wall; c++) {
        const slot = `${side}:${c}`;
        if (wallSlots.has(slot)) return null;
        wallSlots.add(slot);
      }
      if (++wallCount > ROOM_WALL_MAX) return null;
      items.push({ k, i, j, r: rot, ...litOf(k, it) });
      continue;
    }
    const tiles = footprint(spec, i, j, rot);
    if (!spec.flat) {
      for (const [a, b] of tiles) {
        // Bounds, no shared tile, and the tiles where visitors appear stay free.
        if (a >= w || b >= h) return null;
        if (floorTiles.has(`${a},${b}`) || spawn.some(([si, sj]) => si === a && sj === b)) return null;
      }
      for (const [a, b] of tiles) floorTiles.add(`${a},${b}`);
    } else if (tiles.some(([a, b]) => a >= w || b >= h)) return null;
    items.push({ k, i, j, r: rot, ...litOf(k, it) });
  }
  let music = null;
  if (r.music) {
    const ids = r.music.ids;
    const secs = r.music.secs;
    if (!Array.isArray(ids) || !Array.isArray(secs) || !ids.length || ids.length > MUSIC_MAX || ids.length !== secs.length) return null;
    if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 100)) return null;
    if (!secs.every((s) => Number.isFinite(s) && s >= 5 && s <= 4 * 3600)) return null;
    music = { ids: [...ids], secs: secs.map((s) => Math.round(s)), title: cleanText(r.music.title, 60) };
  }
  // L'ambiance de la pièce (tags.ts) : une étiquette, facultative, que l'ascenseur
  // affiche à côté du nom. Une valeur inconnue est ignorée plutôt que refusée.
  const tag = ROOM_TAGS.includes(r.tag) ? r.tag : undefined;
  if (v3) return { v: 3, plan: planId, theme: r.theme, items, music, ...(tag && { tag }) };
  return v2 ? { v: 2, theme: r.theme, items, music, ...(tag && { tag }) } : { theme: r.theme, items, music, ...(tag && { tag }) };
}

const sameMusic = (a, b) => JSON.stringify(a?.ids ?? null) === JSON.stringify(b?.ids ?? null);

/** Les ambiances d'une pièce, du calme au quiz (lib/town/tags.ts). */
export const ROOM_TAGS = ["chill", "dj", "quiz", "libre"];
/** Combien de cœurs une pièce peut garder en mémoire (les plus anciens tombent). */
const LIKE_MAX = 500;
/** La clé d'une pièce dans `state.likes` : le propriétaire et la pièce. */
const likeKey = (owner, slot) => `${owner}~${slot}`;
/** Les cœurs d'une pièce, et si `me` en fait partie. */
const likesOf = (state, owner, slot, me) => {
  const by = Array.isArray(state.likes[likeKey(owner, slot)]?.by) ? state.likes[likeKey(owner, slot)].by : [];
  return { n: by.length, mine: by.includes(me) };
};

/** Les quatre meubles gratuits d'une pièce neuve (defaultRoom), dans l'ordre trié. */
const STARTER_KINDS = "bed,plant,rug,speaker";
/** Une pièce encore dans son état de départ : vide, ou les seuls starters. */
const untouchedRoom = (items) => items.length === 0 || items.map((it) => it.k).sort().join(",") === STARTER_KINDS;

/** One guestbook message as kept on disk: who wrote it, the K7's name then, the words, when. */
export function cleanGuest(g) {
  if (!g || typeof g !== "object" || !isAccount(g.by)) return null;
  const text = cleanText(g.text, GUEST_TEXT_MAX);
  const at = Number.isFinite(g.at) ? Math.round(g.at) : 0;
  if (!text || at <= 0) return null;
  return { by: g.by, name: cleanText(g.name, NAME_MAX), text, at };
}

/** A guestbook read from disk: the entries that make sense, oldest first, the last GUEST_MAX. */
function readGuestbook(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map(cleanGuest)
    .filter((g) => g !== null)
    .sort((a, b) => a.at - b.at)
    .slice(-GUEST_MAX);
}

/** One gift in an inbox as kept on disk: who sent it, the K7's name then, which gift, when, read or not. */
export function cleanGift(g) {
  if (!g || typeof g !== "object" || !isAccount(g.from) || !GIFTS.includes(g.item)) return null;
  const at = Number.isFinite(g.at) ? Math.round(g.at) : 0;
  if (at <= 0) return null;
  return { from: g.from, name: cleanText(g.name, NAME_MAX), item: g.item, at, read: g.read === true };
}

/** A gift inbox read from disk: the entries that make sense, oldest first, the last GIFT_MAX. */
function readInbox(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map(cleanGift)
    .filter((g) => g !== null)
    .sort((a, b) => a.at - b.at)
    .slice(-GIFT_MAX);
}

/** A room's co-hosts read from disk: accounts only (friendship is checked live). */
function readCohosts(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isAccount))].slice(0, COHOST_MAX);
}

/** One track a room's DJ offers to the vote (any id the catalogue may know: the node relays it). */
export function cleanDjOffer(o) {
  if (!o || typeof o !== "object") return null;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  const title = cleanText(o.title, 60);
  const secs = Number(o.secs);
  if (!id || id.length > 100 || !title || !Number.isFinite(secs) || secs < 5 || secs > 4 * 3600) return null;
  return { id, title, secs: Math.round(secs) };
}

/** One round of a multiplayer blind test, as the host's browser sends it. */
export function cleanQuizRound(r) {
  if (!r || typeof r !== "object") return null;
  const artist = cleanText(r.artist, 80);
  if (!Array.isArray(r.options) || r.options.length < 3 || r.options.length > BT_OPTIONS_MAX) return null;
  const options = r.options.map((o) => cleanText(o, 90));
  if (!artist || options.some((o) => !o)) return null;
  // Two identical choices would make a round unplayable.
  if (new Set(options).size !== options.length) return null;
  const answer = int(r.answer, 0, options.length - 1);
  if (answer === null) return null;
  return { artist, options, answer };
}

/** One report as kept on disk: who reported, against whom, a short reason, when, where. */
export function cleanReport(r) {
  if (!r || typeof r !== "object" || !isAccount(r.by) || !isAccount(r.against)) return null;
  if (r.by === r.against || !REPORT_REASONS.includes(r.reason)) return null;
  const at = Number.isFinite(r.at) ? Math.round(r.at) : 0;
  if (at <= 0) return null;
  // A place is internal, not a public text: "room2:<account>" is ~74 characters,
  // so the 40 characters of the one-room era would cut the second room away.
  return { by: r.by, against: r.against, reason: r.reason, at, place: cleanText(r.place, 100) };
}

/** The reports read from disk: the ones that make sense, oldest first, the last REPORT_MAX. */
function readReports(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map(cleanReport)
    .filter((r) => r !== null)
    .sort((a, b) => a.at - b.at)
    .slice(-REPORT_MAX);
}

/**
 * @param state   { pets, rooms, rooms2, friends, guestbooks, guestbooks2, gifts, cohosts } as read from disk (mutated in place)
 * @param persist called after every change worth keeping
 * @param now     clock, for the tests
 */
export function createTown({ state = {}, persist = () => {}, now = Date.now } = {}) {
  state.pets ??= {};
  // The character (the avatar); the K7 above stays the companion. A town opened
  // before this table simply has none, and the default is made on the first pet.
  state.characters ??= {};
  state.rooms ??= {};
  // The apartment's second room (lot D): absent from every older town.json, and
  // validated on read exactly like the first one (the same cleanRoom).
  state.rooms2 ??= {};
  /** "<asker>|<asked>" → { at, ok } */
  state.friends ??= {};
  /** room owner → its last guestbook messages, oldest first (see GUEST_MAX). */
  state.guestbooks ??= {};
  /** room owner → its second room's guestbook (lot D); absent until a visitor writes there. */
  state.guestbooks2 ??= {};
  /** account → the presents friends sent, oldest first (see GIFT_MAX). */
  state.gifts ??= {};
  /** room owner → the friends who may redecorate the room (see COHOST_MAX). */
  state.cohosts ??= {};
  /** the last reports K7s filed (see REPORT_MAX): kept for the node's owner, never sent to a client. */
  state.reports ??= [];
  /** La cassette perdue de la place : { i, j } quand elle est là, null sinon. */
  state.tape ??= null;
  /** Quand la dernière a été ramassée (ou quand le nœud s'est ouvert). */
  state.tapeAt ??= 0;
  /** account → combien de cassettes perdues il a ramassées. */
  state.tapes ??= {};
  /** Les cœurs d'une pièce : "<propriétaire>~<pièce>" → { by: [comptes] }. */
  state.likes ??= {};
  // An older town.json has no guestbooks; a damaged one keeps only the entries that make sense.
  for (const owner of Object.keys(state.guestbooks)) {
    const book = readGuestbook(state.guestbooks[owner]);
    if (isAccount(owner) && book.length) state.guestbooks[owner] = book;
    else delete state.guestbooks[owner];
  }
  // Same for the second room's book (lot D).
  for (const owner of Object.keys(state.guestbooks2)) {
    const book = readGuestbook(state.guestbooks2[owner]);
    if (isAccount(owner) && book.length) state.guestbooks2[owner] = book;
    else delete state.guestbooks2[owner];
  }
  // Same for gift inboxes: no gifts yet on an older town.json, damaged files keep what makes sense.
  for (const account of Object.keys(state.gifts)) {
    const inbox = readInbox(state.gifts[account]);
    if (isAccount(account) && inbox.length) state.gifts[account] = inbox;
    else delete state.gifts[account];
  }
  // Reports: a damaged town.json keeps the ones that make sense; an older one gains an empty list.
  state.reports = readReports(state.reports);
  // Rooms are validated when the file is read: an old 7 × 7 room is kept as it
  // is (cleanRoom accepts the legacy plan), a damaged or impossible one is
  // dropped and the owner gets the default room back on their next visit.
  for (const owner of Object.keys(state.rooms)) {
    const room = cleanRoom(state.rooms[owner]);
    if (isAccount(owner) && state.pets[owner] && room) state.rooms[owner] = room;
    else delete state.rooms[owner];
  }
  // The second room (lot D) follows the same rule; a file written before the
  // apartment simply has none, which means "empty second room" (defaultRoom2).
  for (const owner of Object.keys(state.rooms2)) {
    const room = cleanRoom(state.rooms2[owner]);
    if (isAccount(owner) && state.pets[owner] && room) state.rooms2[owner] = room;
    else delete state.rooms2[owner];
  }
  // Co-hosts are friends of the room's owner: a stale or unknown account is dropped on load.
  const isFriendOnDisk = (a, b) => state.friends[`${a}|${b}`]?.ok === true || state.friends[`${b}|${a}`]?.ok === true;
  for (const owner of Object.keys(state.cohosts)) {
    const list = readCohosts(state.cohosts[owner]).filter((id) => id !== owner && state.pets[id] && isFriendOnDisk(owner, id));
    if (isAccount(owner) && state.pets[owner] && list.length) state.cohosts[owner] = list;
    else delete state.cohosts[owner];
  }

  /** account → session */
  const online = new Map();
  /** place → Set of accounts ("plaza", "room:<owner>" or "room2:<owner>") */
  const places = new Map();
  /**
   * "<place>|<guest>" → UTC day it last wrote. The book keeps 20 messages and the
   * owner may delete one; this alone keeps the one-a-day rule whole (the entries
   * are checked too, so a restart does not lift it). The place holds the slot, so
   * one visitor may write once a day in each room of an apartment.
   */
  const guestDays = new Map();
  /**
   * "<from>|<to>" → UTC day it last offered a gift: one present per friend and
   * per day. The inbox is checked too, so a restart does not lift the rule.
   */
  const giftDays = new Map();
  /** "<reporter>|<reported>" → UTC day of their last report: one a day, so a grudge cannot flood it. */
  const reportDays = new Map();
  /**
   * Ces trois tables ne retiennent qu'un jour par clé (elles servent à dire « déjà
   * fait aujourd'hui »). Leur clé, elle, ne disparaît jamais : on jette les
   * entrées d'un jour passé dès que la table grossit, sinon un nœud qui tourne
   * des mois accumule une ligne par visiteur et par pièce.
   */
  const pruneDays = (map, today) => {
    if (map.size < 5000) return;
    for (const [key, day] of map) if (day < today) map.delete(key);
  };
  /**
   * place ("room:<owner>" or "room2:<owner>") → its DJ mode, while someone is in
   * the room: { on, host, round: { n, offers, votes: Map(account → offer index), endsAt }, history }
   * Gone when the room empties or the host leaves. Keyed by the place since lot D:
   * two rooms of one apartment have their own decks.
   */
  const djs = new Map();
  /**
   * place ("plaza", "room:<owner>" or "room2:<owner>") → the multiplayer blind
   * test played there: { host, rounds, n (current round index), phase, scores:
   * Map(account → right answers), answers: Map(account → pick this round), players:
   * Set, endsAt, roundAt }
   * Kept in memory only: a game is a moment, not something town.json keeps.
   */
  const quizzes = new Map();

  /** The first room of an account (the only one older clients know). */
  const room0Of = (owner) => state.rooms[owner] ?? defaultRoom();
  /**
   * An account's room as the site sees it. The second room of an owner who never
   * saved one is the empty room of the same theme (a second furnished room is not
   * a gift), and it is not written to town.json until it is decorated.
   */
  const roomOf = (owner, slot = 0) => (slot === 1 ? (state.rooms2[owner] ?? defaultRoom2(room0Of(owner).theme)) : room0Of(owner));
  /**
   * Le plan d'une pièce (docs/PLANS.md) : le format v3 le nomme ; v2 et l'ancien
   * format sont le carré. C'est lui qui donne la surface et les arrivées, donc
   * les bornes d'un déplacement.
   */
  const planOf = (room) => PLAN_DEFS[room?.plan] ?? PLAN_DEFS[DEFAULT_PLAN];
  const link = (a, b) => state.friends[`${a}|${b}`] ?? state.friends[`${b}|${a}`];
  const friends = (a, b) => link(a, b)?.ok === true;
  /** What `other` is to `me`: "friend", "sent" (I asked), "received" (they asked) or null. */
  const relation = (me, other) => {
    if (friends(me, other)) return "friend";
    if (state.friends[`${me}|${other}`]) return "sent";
    if (state.friends[`${other}|${me}`]) return "received";
    return null;
  };
  const linksOf = (me) => {
    const out = [];
    for (const key of Object.keys(state.friends)) {
      const [a, b] = key.split("|");
      if (a === me) out.push(b);
      else if (b === me) out.push(a);
    }
    return out;
  };
  const friendList = (me) =>
    linksOf(me)
      .filter((id) => state.pets[id])
      .map((id) => {
        const rel = relation(me, id);
        return { id, pet: state.pets[id], rel, where: rel === "friend" ? (online.get(id)?.place ?? (online.has(id) ? "" : null)) : null };
      });

  const tell = (account, msg) => online.get(account)?.send(JSON.stringify(msg));
  const tellPlace = (place, msg, except) => {
    const text = JSON.stringify(msg);
    for (const a of places.get(place) ?? []) if (a !== except) online.get(a)?.send(text);
  };

  /**
   * La cassette perdue : une seule à la fois dans la place, posée sur une case
   * libre, loin des arrivées. Elle revient TAPE_EVERY après avoir été ramassée.
   * Calculée à l'entrée et au pas (pas de minuterie : un nœud sans personne n'a
   * pas de cassette à montrer). Le compteur vit en mémoire : un redémarrage le
   * remet à zéro, ce qui convient à un objet purement social.
   */
  const TAPE_EVERY = 15 * 60_000;
  const tapeSpawn = () => {
    if (state.tape || now() - state.tapeAt < TAPE_EVERY) return;
    const busy = new Set();
    for (const a of places.get("plaza") ?? []) {
      const o = online.get(a);
      if (o) busy.add(o.i * 32 + o.j);
    }
    for (const [i, j] of PLAZA_SPAWN) busy.add(i * 32 + j);
    const free = [];
    for (let i = 0; i < PLAZA_N; i++) for (let j = 0; j < PLAZA_N; j++) if (!busy.has(i * 32 + j)) free.push([i, j]);
    if (!free.length) return;
    const [i, j] = free[Math.floor((now() / 1000) % free.length)];
    // La piste de la bande : une graine que le site résout sur son catalogue
    // libre (le nœud ne connaît pas les titres). La même pour tout le monde.
    state.tape = { i, j, seed: i * 31 + j * 7 + 1 };
    tellPlace("plaza", { t: "tape", i, j, n: 0 });
  };
  /** Ramasse la cassette si le marcheur vient de poser le pied dessus. */
  const tapePick = (s) => {
    if (s.place !== "plaza" || !state.tape) return;
    if (state.tape.i !== s.i || state.tape.j !== s.j) return;
    const seed = state.tape.seed ?? 0;
    state.tape = null;
    state.tapeAt = now();
    state.tapes[s.account] = (state.tapes[s.account] ?? 0) + 1;
    persist("tapes", s.account);
    tellPlace("plaza", { t: "tape", i: null, j: null, n: 0 });
    tell(s.account, { t: "tapeFound", n: state.tapes[s.account], seed });
  };
  /** Tells `account`'s friends who are connected where it is now (null: gone). */
  const tellFriends = (account) => {
    const s = online.get(account);
    const where = s ? (s.place ?? "") : null;
    for (const id of linksOf(account)) if (friends(account, id)) tell(id, { t: "friend", id: account, where });
  };
  const sendFriends = (account) => tell(account, { t: "friends", list: friendList(account) });

  /** The room and slot a place belongs to, or null on the square ("room:<owner>" = 1, "room2:<owner>" = 2). */
  const roomRef = (place) => {
    if (typeof place !== "string") return null;
    if (place.startsWith("room2:")) return { owner: place.slice(6), slot: 1 };
    if (place.startsWith("room:")) return { owner: place.slice(5), slot: 0 };
    return null;
  };
  /** A room's guestbook (slot 0 or 1), oldest message first. */
  const bookOf = (owner, slot = 0) => (slot === 1 ? (state.guestbooks2[owner] ?? []) : (state.guestbooks[owner] ?? []));
  /** Same UTC day: the node's clock alone decides who has already written today. */
  const sameDay = (a, b) => Math.floor(a / DAY_MS) === Math.floor(b / DAY_MS);
  /** Keeps one room's guestbook, or forgets it when it is empty (town.json stays small). */
  const setBook = (owner, slot, entries) => {
    const books = slot === 1 ? state.guestbooks2 : state.guestbooks;
    if (entries.length) books[owner] = entries;
    else delete books[owner];
  };
  /**
   * A room's guestbook, to everyone inside it (its owner included, when there).
   * `slot` is only written for the second room, so the pre-lot-D message keeps
   * exactly its old shape for every older client and test.
   */
  const tellBook = (owner, slot = 0) =>
    tellPlace(roomPlace(owner, slot), { t: "guestbook", owner, entries: bookOf(owner, slot), now: now(), ...(slot ? { slot } : {}) });

  /** An account's gift inbox, oldest first. */
  const inboxOf = (account) => state.gifts[account] ?? [];
  /** How many of them were never opened. */
  const unreadOf = (account) => inboxOf(account).filter((g) => !g.read).length;
  /** Sends an account its gift inbox (the client shows its badge from `unread`). */
  const sendInbox = (account) => tell(account, { t: "gifts", entries: inboxOf(account), unread: unreadOf(account) });
  /** A room's co-hosts, as long as each one is still a friend with a K7. */
  const cohostsOf = (owner) => (state.cohosts[owner] ?? []).filter((id) => id !== owner && friends(owner, id) && state.pets[id]);
  /** Whether `account` may redecorate and prune `owner`'s room (never its owner). */
  const isCohost = (owner, account) => account !== owner && cohostsOf(owner).includes(account);
  /** Whether `account` may act as the DJ of `owner`'s room (its owner or a co-host, present there). */
  const isHost = (owner, account) => account === owner || isCohost(owner, account);
  /** A room's co-hosts, with their K7s for the client. */
  const cohostList = (owner) => cohostsOf(owner).map((id) => ({ id, pet: state.pets[id] }));
  /** Tells everyone concerned the room's new co-hosts: its owner, its co-hosts and its visitors (both rooms). */
  const tellCohosts = (owner) => {
    const msg = { t: "cohost", owner, cohosts: cohostList(owner) };
    tell(owner, msg);
    for (const id of cohostsOf(owner)) tell(id, msg);
    tellPlace(roomPlace(owner, 0), msg);
    tellPlace(roomPlace(owner, 1), msg);
  };

  /** How many votes each offer of a DJ round got, in offer order. */
  const tally = (round) => round.offers.map((_, k) => [...round.votes.values()].filter((v) => v === k).length);
  /** A room's DJ mode as the site reads it: the round (offers, tally, when it closes) and the short history. */
  const djView = (dj) => ({
    on: dj.on,
    host: dj.host,
    round: dj.round ? { n: dj.round.n, offers: dj.round.offers, votes: tally(dj.round), voters: dj.round.votes.size, endsAt: dj.round.endsAt } : null,
    history: dj.history,
  });
  /** Sends a room's DJ mode to everyone inside that room (its second room has its own decks). */
  const tellDj = (place, owner) => {
    const dj = djs.get(place);
    tellPlace(place, dj ? { t: "dj", owner, ...djView(dj) } : { t: "dj", owner, on: false });
  };
  /** The multiplayer blind test's scores, best first, with each K7's name (shared, not individual: it is a team score). */
  const scoreList = (quiz) =>
    [...quiz.players]
      .map((id) => ({ id, name: state.pets[id]?.name ?? "", score: quiz.scores.get(id) ?? 0 }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const teamScore = (quiz) => [...quiz.scores.values()].reduce((n, s) => n + s, 0);
  /** The question the players currently see (never its answer: the node keeps that until the round is closed). */
  const quizQuestion = (quiz) => ({ n: quiz.n + 1, round: { n: quiz.n + 1, artist: quiz.rounds[quiz.n].artist, options: quiz.rounds[quiz.n].options, endsAt: quiz.endsAt } });
  /** Sends the running blind test to everyone in its place (no answer inside). */
  const tellQuiz = (place, msg) => tellPlace(place, msg);
  /** Everyone in a place right now, as a set. */
  const whoIsIn = (place) => new Set(places.get(place) ?? []);

  function leavePlace(s) {
    if (!s.place) return;
    const place = s.place;
    const here = roomRef(place);
    const set = places.get(place);
    set?.delete(s.account);
    if (set && !set.size) places.delete(place);
    tellPlace(place, { t: "leave", id: s.account });
    // A room's DJ and a blind test belong to the host present there: their leaving ends them.
    if (here) {
      const dj = djs.get(place);
      if (dj && dj.host === s.account) {
        djs.delete(place);
        tellPlace(place, { t: "dj", owner: here.owner, on: false });
      }
    }
    const quiz = quizzes.get(place);
    if (quiz && quiz.host === s.account) {
      quizzes.delete(place);
      tellPlace(place, { t: "bt", op: "end", cancelled: true, total: quiz.total, team: teamScore(quiz), scores: scoreList(quiz) });
    }
    s.listening = false;
    s.place = null;
  }

  const fail = (s, code) => s.send(JSON.stringify({ t: "error", code }));

  const handlers = {
    pet(s, m) {
      const pet = cleanPet(m.pet);
      if (!pet) return fail(s, "pet");
      const first = !state.pets[s.account];
      state.pets[s.account] = pet;
      if (first) {
        state.rooms[s.account] ??= { ...defaultRoom() };
        // A new account gets a character at once: nobody walks around as nothing.
        state.characters[s.account] ??= { ...DEFAULT_CHARACTER };
      }
      persist("pets", s.account);
      if (first) {
        persist("rooms", s.account);
        persist("characters", s.account);
      }
      s.send(JSON.stringify({ t: "pet", id: s.account, pet, character: state.characters[s.account] ?? null, room: roomOf(s.account), rooms: [roomOf(s.account, 0), roomOf(s.account, 1)] }));
      if (s.place) tellPlace(s.place, { t: "pet", id: s.account, pet }, s.account);
    },
    character(s, m) {
      // What a listener looks like: a permutation of our own parts, never an upload.
      // Allowed before any K7: the character comes first, the companion later.
      const character = cleanCharacter(m.character);
      if (!character) return fail(s, "character");
      state.characters[s.account] = character;
      persist("characters", s.account);
      s.send(JSON.stringify({ t: "character", id: s.account, character }));
      if (s.place) tellPlace(s.place, { t: "character", id: s.account, character }, s.account);
    },
    join(s, m) {
      const pet = state.pets[s.account];
      if (!pet) return fail(s, "nopet");
      const place = m.place;
      /** { owner, slot } inside a room, null on the square. */
      const here = place === "plaza" ? null : roomRef(place);
      if (place !== "plaza") {
        if (!here || !isAccount(here.owner) || !state.pets[here.owner]) return fail(s, "noroom");
        if (here.owner !== s.account && !friends(here.owner, s.account)) return fail(s, "notfriend");
      }
      if (s.place === place) return;
      const inside = places.get(place)?.size ?? 0;
      if (inside >= (here ? ROOM_MAX : PLAZA_MAX)) return fail(s, "full");
      leavePlace(s);
      const spawn = here ? planOf(roomOf(here.owner, here.slot)).spawn : PLAZA_SPAWN;
      const [i, j] = spawn[inside % spawn.length];
      Object.assign(s, { place, i, j, a: "", listening: false });
      const who = [...(places.get(place) ?? [])].map((a) => {
        const o = online.get(a);
        return { id: a, pet: state.pets[a], character: state.characters[a] ?? null, i: o.i, j: o.j, a: o.a };
      });
      if (!places.has(place)) places.set(place, new Set());
      places.get(place).add(s.account);
      // Who listens along is sent apart: the site shows a small note over those K7s.
      const listening = [...(places.get(place) ?? [])].filter((a) => online.get(a)?.listening === true);
      const dj = here ? djs.get(place) : null;
      const quiz = quizzes.get(place);
      s.send(
        JSON.stringify({
          t: "joined",
          place,
          i,
          j,
          who,
          listening,
          ...(here && {
            slot: here.slot,
            room: roomOf(here.owner, here.slot),
            owner: { id: here.owner, pet: state.pets[here.owner] },
            guestbook: bookOf(here.owner, here.slot),
            cohosts: cohostList(here.owner),
            likes: likesOf(state, here.owner, here.slot, s.account),
            ...(dj && { dj: djView(dj) }),
          }),
          ...(quiz && { quiz: { host: quiz.host, ...quizQuestion(quiz), answered: quiz.answers.size, scores: scoreList(quiz) } }),
          tape: place === "plaza" ? state.tape : null,
          tapes: state.tapes[s.account] ?? 0,
          now: now(),
        }),
      );
      tellPlace(place, { t: "enter", id: s.account, pet, character: state.characters[s.account] ?? null, i, j }, s.account);
      // Après l'envoi : le joueur doit déjà être dans la place pour recevoir le
      // message de la cassette (tellPlace ne parle qu'aux présents).
      if (place === "plaza") tapeSpawn();
      tellFriends(s.account);
    },
    leave(s) {
      if (!s.place) return;
      leavePlace(s);
      tellFriends(s.account);
    },
    move(s, m) {
      if (!s.place) return;
      const at = now();
      if (at - (s.movedAt ?? 0) < MOVE_DELAY) return;
      // Les bornes sont celles du plan de la pièce, pas celles du carré.
      const here = roomRef(s.place);
      const plan = planOf(here ? roomOf(here.owner, here.slot) : null);
      const w = s.place === "plaza" ? PLAZA_N : plan.w;
      const h = s.place === "plaza" ? PLAZA_N : plan.h;
      const i = int(m.i, 0, w - 1);
      const j = int(m.j, 0, h - 1);
      const a = ACTIONS.includes(m.a) ? m.a : "";
      if (i === null || j === null) return;
      // Une action revendiquée doit avoir un meuble sous les pieds : sans ce
      // contrôle, un client pouvait se déclarer assis ou endormi n'importe où.
      if (a && s.place !== "plaza") {
        const inRoom = roomOf(here.owner, here.slot);
        const onTile = Array.isArray(inRoom?.items) && inRoom.items.some((it) => it.i === i && it.j === j);
        if (!onTile) return fail(s, "move");
      }
      Object.assign(s, { i, j, a });
      s.movedAt = at;
      tapePick(s);
      tellPlace(s.place, { t: "move", id: s.account, i, j, a }, s.account);
    },
    emote(s, m) {
      if (!s.place || !EMOTES.includes(m.e)) return;
      tellPlace(s.place, { t: "emote", id: s.account, e: m.e }, s.account);
    },
    react(s, m) {
      // A musical reaction (fire, vibe…): a bubble above the K7, then gone. Silently
      // dropped when too fast: a reaction is a party trick, never a way to flood.
      if (!s.place || !REACTIONS.includes(m.e)) return fail(s, "react");
      const t = now();
      if (t - (s.reactedAt ?? 0) < REACT_DELAY) return fail(s, "slow");
      s.reactedAt = t;
      tellPlace(s.place, { t: "react", id: s.account, e: m.e }, s.account);
    },
    listen(s, m) {
      // "I listen along to the room's music": shown as a small note over the K7.
      if (!s.place) return;
      const on = m.on === true;
      if (s.listening === on) return;
      s.listening = on;
      tellPlace(s.place, { t: "listen", id: s.account, on }, s.account);
    },
    say(s, m) {
      if (!s.place) return;
      const text = maskBanned(cleanText(m.text, SAY_MAX));
      if (!text) return;
      if (now() - s.saidAt < 1200) return fail(s, "slow");
      s.saidAt = now();
      // Chuchotement : la bulle ne part qu'à la personne visée, et seulement si
      // elle est dans le même lieu. L'expéditeur la reçoit aussi : il doit voir
      // ce qu'il vient de dire, et personne d'autre ne le voit.
      const to = typeof m.to === "string" && isAccount(m.to) && m.to !== s.account ? m.to : null;
      if (to) {
        if (!places.get(s.place)?.has(to)) return fail(s, "whisper");
        const whisper = JSON.stringify({ t: "say", id: s.account, text, to, whisper: true });
        online.get(s.account)?.send(whisper);
        online.get(to)?.send(whisper);
        return;
      }
      tellPlace(s.place, { t: "say", id: s.account, text }, s.account);
    },
    like(s, m) {
      // Un cœur par pièce et par compte : on aime l'endroit où l'on est, une fois.
      if (s.place === "plaza") return fail(s, "room");
      const here = roomRef(s.place);
      if (!here) return fail(s, "room");
      const key = likeKey(here.owner, here.slot);
      const cur = state.likes[key] && Array.isArray(state.likes[key].by) ? state.likes[key] : { by: [] };
      if (cur.by.includes(s.account)) return;
      const next = { by: [...cur.by, s.account].slice(-LIKE_MAX) };
      state.likes[key] = next;
      persist("likes", key);
      tellPlace(s.place, { t: "like", n: next.by.length });
      tell(s.account, { t: "like", n: next.by.length, mine: true });
    },
    guestbook(s, m) {
      // The book of the room one is in, or one's own (either room) from wherever one is.
      const owner = typeof m.owner === "string" && isAccount(m.owner) ? m.owner : null;
      const slot = m.slot === undefined ? 0 : int(m.slot, 0, 1);
      if (!owner || slot === null) return fail(s, "guestbook");
      if (owner !== s.account && s.place !== roomPlace(owner, slot)) return fail(s, "guestbook");
      s.send(JSON.stringify({ t: "guestbook", owner, entries: bookOf(owner, slot), now: now(), ...(slot ? { slot } : {}) }));
    },
    guest(s, m) {
      const here = roomRef(s.place);
      // Visitors write, in the room they are in (never on the square), never in their own book or one they co-host.
      if (!here || here.owner === s.account || isCohost(here.owner, s.account)) return fail(s, "guestbook");
      const { owner, slot } = here;
      const text = maskBanned(cleanText(m.text, GUEST_TEXT_MAX));
      if (!text) return fail(s, "guesttext");
      const t = now();
      // One message per visitor and per room a day, then a pause between two messages.
      const day = Math.floor(t / DAY_MS);
      const dayKey = `${roomPlace(owner, slot)}|${s.account}`;
      if (guestDays.get(dayKey) === day || bookOf(owner, slot).some((g) => g.by === s.account && sameDay(g.at, t))) return fail(s, "guestday");
      if (t - (s.guestAt ?? 0) < GUEST_DELAY) return fail(s, "slow");
      s.guestAt = t;
      guestDays.set(dayKey, day);
      pruneDays(guestDays, day);
      setBook(owner, slot, [...bookOf(owner, slot), { by: s.account, name: state.pets[s.account].name, text, at: t }].slice(-GUEST_MAX));
      persist(slot === 1 ? "guestbooks2" : "guestbooks", owner);
      tellBook(owner, slot);
    },
    guestdel(s, m) {
      // The room's owner (or a co-host) prunes its book: one message, or all of it.
      const here = roomRef(s.place);
      const target = here && (here.owner === s.account || isCohost(here.owner, s.account)) ? here : { owner: s.account, slot: 0 };
      const { owner, slot } = target;
      const all = m.all === true;
      const at = all ? null : Number.isFinite(m.at) ? Math.round(m.at) : null;
      if (!all && at === null) return fail(s, "guestbook");
      const entries = bookOf(owner, slot);
      if (!entries.length) return;
      let next;
      if (all) next = [];
      else {
        next = entries.filter((g) => g.at !== at);
        if (next.length === entries.length) return;
      }
      setBook(owner, slot, next);
      persist(slot === 1 ? "guestbooks2" : "guestbooks", owner);
      tellBook(owner, slot);
    },
    room(s, m) {
      if (!state.pets[s.account]) return fail(s, "nopet");
      // Whose room: one's own, or one co-hosted (never someone else's, and never
      // to take over the owner's room: only its theme, furniture and music change).
      // `slot` picks the apartment's room (lot D); an older client sends none and
      // saves the first room, exactly as it always did.
      const slot = m.slot === undefined ? 0 : int(m.slot, 0, 1);
      if (slot === null) return fail(s, "room");
      let owner = s.account;
      if (m.owner !== undefined && m.owner !== s.account) {
        if (!isAccount(m.owner) || !isCohost(m.owner, s.account)) return fail(s, "room");
        owner = m.owner;
      }
      const room = cleanRoom(m.room);
      if (!room) return fail(s, "room");
      const before = roomOf(owner, slot);
      // Une pièce meublée ne change pas de forme (docs/PLANS.md) : sinon ses
      // meubles disparaîtraient sans confirmation. On compare les plans
      // EFFECTIFS : un envoi en v2 (sans `plan`) vaut carré et doit donc être
      // refusé sur une pièce meublée enregistrée en 12 × 6.
      const wantedPlan = room.plan ?? DEFAULT_PLAN;
      const currentPlan = before.plan ?? DEFAULT_PLAN;
      if (wantedPlan !== currentPlan && !untouchedRoom(before.items)) return fail(s, "room");
      // The music's clock starts when it is picked; everyone derives the position from it.
      const saved = { ...room, since: sameMusic(before.music, room.music) ? before.since : room.music ? now() : 0 };
      if (slot === 1) state.rooms2[owner] = saved;
      else state.rooms[owner] = saved;
      persist(slot === 1 ? "rooms2" : "rooms", owner);
      const msg = { t: "room", owner, slot, room: saved, now: now() };
      s.send(JSON.stringify(msg));
      tellPlace(roomPlace(owner, slot), msg, s.account);
    },
    friend(s, m) {
      const id = m.id;
      if (!isAccount(id) || id === s.account) return fail(s, "friend");
      const mine = `${s.account}|${id}`;
      const theirs = `${id}|${s.account}`;
      if (m.op === "add") {
        if (!state.pets[id]) return fail(s, "nopet2");
        if (friends(s.account, id) || state.friends[mine]) return;
        if (state.friends[theirs]) state.friends[theirs].ok = true;
        else {
          if (linksOf(s.account).length >= FRIENDS_MAX) return fail(s, "toomany");
          state.friends[mine] = { at: now(), ok: false };
        }
      } else if (m.op === "accept") {
        if (!state.friends[theirs]) return;
        state.friends[theirs].ok = true;
      } else if (m.op === "remove") {
        if (!state.friends[mine] && !state.friends[theirs]) return;
        delete state.friends[mine];
        delete state.friends[theirs];
        // No longer friends: neither co-hosts the other's room, and a visitor leaves it.
        for (const [owner, co] of [[s.account, id], [id, s.account]]) {
          const list = state.cohosts[owner];
          if (!list?.includes(co)) continue;
          const next = list.filter((x) => x !== co);
          if (next.length) state.cohosts[owner] = next;
          else delete state.cohosts[owner];
          tellCohosts(owner);
        }
        for (const [guest, owner] of [[s.account, id], [id, s.account]]) {
          const g = online.get(guest);
          const at = g ? roomRef(g.place) : null;
          // Either room of the ex-friend's apartment is closed to them now.
          if (at && at.owner === owner) {
            leavePlace(g);
            g.send(JSON.stringify({ t: "out", code: "notfriend" }));
          }
        }
      } else return fail(s, "friend");
      // A removal also drops both sides' co-host lists: persist them too, so the
      // database cannot keep a co-host the rules already dropped.
      persist("friends", mine, theirs);
      persist("cohosts", s.account, id);
      sendFriends(s.account);
      sendFriends(id);
    },
    friends(s) {
      sendFriends(s.account);
    },
    invite(s, m) {
      const id = m.id;
      if (!isAccount(id) || !friends(s.account, id)) return fail(s, "notfriend");
      // Only to the square, or to one of one's own two rooms (a friend may always enter it).
      const here = roomRef(s.place);
      if (s.place !== "plaza" && !(here && here.owner === s.account)) return fail(s, "invite");
      if (!online.has(id)) return fail(s, "offline");
      if (now() - (s.invited.get(id) ?? 0) < 10_000) return fail(s, "slow");
      s.invited.set(id, now());
      // The place already carries the room (room:<owner> or room2:<owner>): "aller" joins it as it is.
      tell(id, { t: "invite", from: s.account, pet: state.pets[s.account], place: s.place });
    },
    gift(s, m) {
      // A present for a friend: one a day and per friend, kept in their inbox.
      if (!state.pets[s.account]) return fail(s, "nopet");
      const to = m.to;
      const item = m.item;
      if (!isAccount(to) || to === s.account || !GIFTS.includes(item)) return fail(s, "gift");
      if (!friends(s.account, to)) return fail(s, "notfriend");
      const t = now();
      const day = Math.floor(t / DAY_MS);
      const dayKey = `${s.account}|${to}`;
      if (giftDays.get(dayKey) === day || inboxOf(to).some((g) => g.from === s.account && sameDay(g.at, t))) return fail(s, "giftday");
      giftDays.set(dayKey, day);
      pruneDays(giftDays, day);
      // The oldest gift makes room for a new one: an inbox is a keepsake, not an archive.
      state.gifts[to] = [...inboxOf(to), { from: s.account, name: state.pets[s.account].name, item, at: t, read: false }].slice(-GIFT_MAX);
      persist("gifts", to);
      s.send(JSON.stringify({ t: "giftsent", to, item, at: t }));
      // Someone online sees the present arrive (and its badge go up).
      if (online.has(to)) sendInbox(to);
    },
    gifts(s, m) {
      // One's inbox; `read: true` marks every present opened, then sends it back.
      if (m.read === true) {
        const inbox = inboxOf(s.account);
        if (inbox.some((g) => !g.read)) {
          state.gifts[s.account] = inbox.map((g) => ({ ...g, read: true }));
          persist("gifts", s.account);
        }
      }
      sendInbox(s.account);
    },
    cohost(s, m) {
      // The room's owner makes a friend a co-host (or removes one): a co-host
      // redecorates the room and prunes its guestbook, never the reverse.
      const id = m.id;
      if (!isAccount(id) || id === s.account) return fail(s, "cohost");
      if (!state.pets[id] || !friends(s.account, id)) return fail(s, "notfriend");
      // Sans `op`, c'est un ajout (le format que les clients d'avant envoient).
      // Une valeur explicitement inconnue est refusée : on ne devine pas.
      if (m.op !== undefined && m.op !== "add" && m.op !== "remove") return fail(s, "cohost");
      const op = m.op === "remove" ? "remove" : "add";
      const list = cohostsOf(s.account);
      let next;
      if (op === "remove") {
        next = list.filter((x) => x !== id);
        if (next.length === list.length) return;
      } else {
        if (list.includes(id)) return;
        if (list.length >= COHOST_MAX) return fail(s, "cohostmax");
        next = [...list, id];
      }
      if (next.length) state.cohosts[s.account] = next;
      else delete state.cohosts[s.account];
      persist("cohosts", s.account);
      tellCohosts(s.account);
    },
    dj(s, m) {
      // A room's DJ mode, run by its owner or a co-host present in the room.
      // "on" turns it on; "offer" opens a round of DJ_OFFERS offers at most;
      // "next" closes the round, the most-voted offer wins; "off" ends it.
      // The decks belong to the place (lot D): the apartment's two rooms have
      // their own DJ mode, and its owner or a co-host runs each one.
      const place = s.place;
      const here = roomRef(place);
      if (!here) return fail(s, "dj");
      const owner = here.owner;
      const op = m.op;
      if (op === "on") {
        if (!isHost(owner, s.account)) return fail(s, "djhost");
        const dj = djs.get(place);
        if (!dj) djs.set(place, { on: true, host: s.account, round: null, roundN: 0, history: [] });
        // The room's owner may take the decks from a co-host; a co-host may not.
        else if (dj.host !== s.account) {
          if (s.account !== owner) return fail(s, "djhost");
          dj.host = s.account;
          dj.round = null;
        }
        tellDj(place, owner);
        return;
      }
      const dj = djs.get(place);
      if (!dj || !dj.on) return fail(s, "dj");
      if (op === "off") {
        if (!isHost(owner, s.account)) return fail(s, "djhost");
        djs.delete(place);
        tellPlace(place, { t: "dj", owner, on: false });
        return;
      }
      if (dj.host !== s.account) return fail(s, "djhost");
      if (op === "offer") {
        const t = now();
        if (t - (s.djAt ?? 0) < DJ_OFFER_DELAY) return fail(s, "slow");
        if (dj.round) return fail(s, "djround");
        if (!Array.isArray(m.offers) || m.offers.length < 2 || m.offers.length > DJ_OFFERS) return fail(s, "dj");
        const offers = m.offers.map(cleanDjOffer);
        if (offers.some((o) => o === null)) return fail(s, "dj");
        if (new Set(offers.map((o) => o.id)).size !== offers.length) return fail(s, "dj");
        s.djAt = t;
        dj.roundN += 1;
        dj.round = { n: dj.roundN, offers, votes: new Map(), endsAt: t + DJ_VOTE_MS };
        tellDj(place, owner);
        return;
      }
      if (op === "next") {
        const round = dj.round;
        if (!round) return fail(s, "djround");
        const votes = tally(round);
        // The most-voted offer wins; a tie goes to the first one offered.
        let pick = 0;
        for (let k = 1; k < votes.length; k++) if (votes[k] > votes[pick]) pick = k;
        const track = round.offers[pick];
        dj.history = [...dj.history, { n: round.n, title: track.title, pick, votes }].slice(-DJ_HISTORY_MAX);
        dj.round = null;
        // The site shows the result and its host makes the winner play (the room's music clock stays the only source).
        tellPlace(place, { t: "dj", owner, ...djView(dj), result: { n: round.n, pick, track, votes } });
        return;
      }
      return fail(s, "dj");
    },
    vote(s, m) {
      // One vote per K7 per round: the most-voted offer wins when the host closes it.
      const place = s.place;
      const here = roomRef(place);
      if (!here) return fail(s, "vote");
      const dj = djs.get(place);
      if (!dj?.on || !dj.round) return fail(s, "djround");
      if (dj.host === s.account) return fail(s, "djhost");
      const pick = int(m.pick, 0, dj.round.offers.length - 1);
      if (pick === null) return fail(s, "vote");
      if (now() > dj.round.endsAt) return fail(s, "djclosed");
      if (dj.round.votes.has(s.account)) return fail(s, "voted");
      dj.round.votes.set(s.account, pick);
      tellDj(place, here.owner);
    },
    bt(s, m) {
      // A multiplayer blind test: the host's browser makes the rounds and sends
      // the answer with each; the node keeps it secret, scores the answers, and
      // reveals it only when the round closes. One game per place at a time.
      const place = s.place;
      if (!place) return fail(s, "bt");
      const op = m.op;
      if (op === "start") {
        const t = now();
        if (quizzes.has(place)) return fail(s, "btbusy");
        if (t - (s.btAt ?? 0) < BT_START_DELAY) return fail(s, "slow");
        if (!Array.isArray(m.rounds) || m.rounds.length < BT_ROUNDS_MIN || m.rounds.length > BT_ROUNDS_MAX) return fail(s, "bt");
        const rounds = m.rounds.map(cleanQuizRound);
        if (rounds.some((r) => r === null)) return fail(s, "bt");
        s.btAt = t;
        const quiz = { host: s.account, rounds, total: rounds.length, n: 0, phase: "round", scores: new Map(), answers: new Map(), players: whoIsIn(place), endsAt: t + BT_ANSWER_MS, roundAt: t };
        quizzes.set(place, quiz);
        tellQuiz(place, { t: "bt", op: "start", host: s.account, total: quiz.total, ...quizQuestion(quiz), answered: 0 });
        return;
      }
      const quiz = quizzes.get(place);
      if (!quiz) return fail(s, "bt");
      if (op === "answer") {
        if (quiz.phase !== "round") return fail(s, "btround");
        // The round's number is checked, so an answer can never land on another round.
        if (!Number.isInteger(m.round) || m.round !== quiz.n + 1) return fail(s, "btround");
        if (quiz.answers.has(s.account)) return fail(s, "btanswered");
        const pick = int(m.pick, 0, quiz.rounds[quiz.n].options.length - 1);
        if (pick === null) return fail(s, "btanswer");
        if (now() > quiz.endsAt) return fail(s, "btclosed");
        quiz.answers.set(s.account, pick);
        quiz.players.add(s.account);
        tellQuiz(place, { t: "bt", op: "answered", n: quiz.n + 1, answered: quiz.answers.size });
        return;
      }
      if (quiz.host !== s.account) return fail(s, "bthost");
      if (op === "next") {
        const t = now();
        if (t - quiz.roundAt < BT_MIN_ROUND_MS) return fail(s, "slow");
        const round = quiz.rounds[quiz.n];
        // A right answer is one point for the team; wrong or no answer gives none.
        for (const [account, pick] of quiz.answers) if (pick === round.answer) quiz.scores.set(account, (quiz.scores.get(account) ?? 0) + 1);
        quiz.answers = new Map();
        quiz.n += 1;
        if (quiz.n >= quiz.total) {
          quizzes.delete(place);
          tellQuiz(place, { t: "bt", op: "end", total: quiz.total, team: teamScore(quiz), scores: scoreList(quiz) });
          return;
        }
        quiz.endsAt = t + BT_ANSWER_MS;
        quiz.roundAt = t;
        // Reveal the answer of the round just closed, and open the next one.
        // `quizQuestion` porte deja une cle `n` (celle de la manche suivante) :
        // placee apres, elle ecrasait le numero de la manche revelee.
        tellQuiz(place, { t: "bt", op: "reveal", ...quizQuestion(quiz), n: quiz.n, total: quiz.total, answer: round.answer, title: round.options[round.answer], scores: scoreList(quiz) });
        return;
      }
      if (op === "stop") {
        quizzes.delete(place);
        tellQuiz(place, { t: "bt", op: "end", cancelled: true, total: quiz.total, team: teamScore(quiz), scores: scoreList(quiz) });
        return;
      }
      return fail(s, "bt");
    },
    report(s, m) {
      // A report from a K7's card: a short reason, kept on the node only (capped,
      // one a day per K7 and per reporter). Nobody is told, not even the reported K7.
      if (!state.pets[s.account]) return fail(s, "nopet");
      const against = m.id;
      const reason = m.reason;
      if (!isAccount(against) || against === s.account || !state.pets[against] || !REPORT_REASONS.includes(reason)) return fail(s, "report");
      const t = now();
      const day = Math.floor(t / DAY_MS);
      const dayKey = `${s.account}|${against}`;
      if (reportDays.get(dayKey) === day || state.reports.some((r) => r.by === s.account && r.against === against && sameDay(r.at, t))) return fail(s, "reportday");
      reportDays.set(dayKey, day);
      pruneDays(reportDays, day);
      // The oldest reports make room for the newest: a filter's log, not an archive.
      state.reports = [...state.reports, { by: s.account, against, reason, at: t, place: cleanText(s.place ?? "", 100) }].slice(-REPORT_MAX);
      persist("reports");
      s.send(JSON.stringify({ t: "reported", id: against, at: t }));
    },
    ping(s) {
      s.send('{"t":"pong"}');
    },
  };

  return {
    /** A proven account connects; returns what the socket calls. */
    open(account, send, close) {
      const old = online.get(account);
      if (old) {
        // One window per account: the newest one plays.
        old.send(JSON.stringify({ t: "out", code: "replaced" }));
        leavePlace(old);
        old.dead = true;
        old.close();
      }
      const s = { account, send, close, place: null, i: 0, j: 0, a: "", saidAt: 0, guestAt: 0, invited: new Map(), tokens: 40, at: now(), dead: false, listening: false, reactedAt: 0, djAt: 0, btAt: 0 };
      online.set(account, s);
      const pet = state.pets[account] ?? null;
      // `room` keeps the first room (older clients read it); `rooms` is the
      // apartment (lot D): [room 1, room 2] where room 2 defaults to empty.
      send(
        JSON.stringify({
          t: "welcome",
          me: account,
          pet,
          // Le personnage : sans lui, on se voyait soi-même en avatar par défaut
          // après un rechargement, alors que les autres nous voyaient bien.
          character: state.characters[account] ?? null,
          room: pet ? roomOf(account, 0) : null,
          rooms: pet ? [roomOf(account, 0), roomOf(account, 1)] : null,
          friends: friendList(account),
          now: now(),
        }),
      );
      tellFriends(account);
      return {
        message(text) {
          if (s.dead) return;
          // 40 messages at once, then 12 per second: far above what playing sends.
          const t = now();
          s.tokens = Math.min(40, s.tokens + ((t - s.at) / 1000) * 12);
          s.at = t;
          if (--s.tokens < 0) {
            s.send(JSON.stringify({ t: "out", code: "flood" }));
            return close();
          }
          let m;
          try {
            m = JSON.parse(text);
          } catch {
            return;
          }
          if (!m || typeof m !== "object" || typeof m.t !== "string" || !Object.hasOwn(handlers, m.t)) return;
          handlers[m.t](s, m);
        },
        closed() {
          if (s.dead) return;
          s.dead = true;
          leavePlace(s);
          if (online.get(account) === s) online.delete(account);
          tellFriends(account);
        },
      };
    },
    stats: () => ({ online: online.size, plaza: places.get("plaza")?.size ?? 0, pets: Object.keys(state.pets).length }),
  };
}
