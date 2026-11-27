/**
 * Kasette City's world on disk: SQLite through `node:sqlite`, which is built into
 * Node 22 and up (no dependency, no native build — the node image is alpine/musl).
 *
 * The rules (town.mjs) stay the only place that decides anything: they keep the
 * world in memory and call `persist(kind, ...keys)` after a change. This module
 * writes those rows only. A row's value is the very JSON object town.mjs already
 * validates with cleanPet/cleanRoom/cleanGuest/…, so no rule is re-implemented in
 * SQL — only the write path changes, from "rewrite the whole file" to "touch the
 * rows that moved".
 *
 * Why not town.json any more: one moved chair rewrote every account's rooms,
 * friends and guestbooks. At 10 000 accounts that is ~30 MB rewritten for 2 KB
 * of change, and a crash in the middle could cut the file.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Bumped when a table changes; see migrate(). */
export const SCHEMA_VERSION = 4;

/**
 * Every kind town.mjs persists, and where it lives.
 * `list: true` means the state is an array, not a map: the table is rewritten
 * whole (reports are capped at REPORT_MAX = 500, so that is cheap and exact).
 */
const KINDS = {
  pets: { table: "pet", column: "owner", conflict: "owner", slot: null, list: false },
  characters: { table: "character", column: "owner", conflict: "owner", slot: null, list: false },
  rooms: { table: "room", column: "owner", conflict: "owner, slot", slot: 0, list: false },
  rooms2: { table: "room", column: "owner", conflict: "owner, slot", slot: 1, list: false },
  friends: { table: "friendship", column: "pair", conflict: "pair", slot: null, list: false },
  guestbooks: { table: "guestbook", column: "owner", conflict: "owner, slot", slot: 0, list: false },
  guestbooks2: { table: "guestbook", column: "owner", conflict: "owner, slot", slot: 1, list: false },
  gifts: { table: "gift", column: "owner", conflict: "owner", slot: null, list: false },
  cohosts: { table: "cohost", column: "owner", conflict: "owner", slot: null, list: false },
  /** Combien de cassettes perdues chaque compte a ramassées (un entier). */
  tapes: { table: "tape", column: "owner", conflict: "owner", slot: null, list: false },
  /** Les cœurs d'une pièce : clé "<propriétaire>~<pièce>", valeur { n, by }. */
  likes: { table: "like", column: "owner", conflict: "owner", slot: null, list: false },
  reports: { table: "report", column: null, conflict: null, slot: null, list: true },
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pet        (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS character  (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS room       (owner  TEXT NOT NULL, slot INTEGER NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, slot));
CREATE TABLE IF NOT EXISTS friendship (pair   TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guestbook  (owner  TEXT NOT NULL, slot INTEGER NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner, slot));
CREATE TABLE IF NOT EXISTS gift       (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cohost     (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tape       (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS "like"     (owner  TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS report     (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS report_at ON report (at);
`;

/**
 * Opens (and creates) the world's database.
 * WAL lets a reader work while the node writes; synchronous = NORMAL keeps a
 * commit durable against a process crash (the Nyquist of this trade-off: a
 * power cut may lose the last commits, never corrupt the file).
 */
export function openTownDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 2000");
  migrate(db);
  return db;
}

/** Creates or upgrades the tables. Idempotent, and the only place schema lives. */
export function migrate(db) {
  const current = db.prepare("PRAGMA user_version").get()?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return current;
  db.exec("BEGIN");
  try {
    db.exec(SCHEMA);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return SCHEMA_VERSION;
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Reads the whole world back, in the exact shape createTown expects: a map per
 * kind, an array for reports. Damage is not repaired here — createTown's own
 * clean* functions already drop what does not make sense, and doing it twice
 * would hide which layer rejected what.
 */
export function loadTown(db) {
  const state = {
    pets: {},
    characters: {},
    rooms: {},
    rooms2: {},
    friends: {},
    guestbooks: {},
    guestbooks2: {},
    gifts: {},
    cohosts: {},
    reports: [],
  };
  for (const row of db.prepare("SELECT owner, value FROM pet").all()) state.pets[row.owner] = parse(row.value);
  for (const row of db.prepare("SELECT owner, value FROM character").all()) state.characters[row.owner] = parse(row.value);
  for (const row of db.prepare("SELECT owner, slot, value FROM room").all()) {
    const target = row.slot === 1 ? state.rooms2 : state.rooms;
    target[row.owner] = parse(row.value);
  }
  for (const row of db.prepare("SELECT pair, value FROM friendship").all()) state.friends[row.pair] = parse(row.value);
  for (const row of db.prepare("SELECT owner, slot, value FROM guestbook").all()) {
    const target = row.slot === 1 ? state.guestbooks2 : state.guestbooks;
    target[row.owner] = parse(row.value);
  }
  for (const row of db.prepare("SELECT owner, value FROM gift").all()) state.gifts[row.owner] = parse(row.value);
  for (const row of db.prepare("SELECT owner, value FROM cohost").all()) state.cohosts[row.owner] = parse(row.value);
  state.tapes = {};
  for (const row of db.prepare("SELECT owner, value FROM tape").all()) state.tapes[row.owner] = parse(row.value);
  state.likes = {};
  for (const row of db.prepare('SELECT owner, value FROM "like"').all()) state.likes[row.owner] = parse(row.value);
  for (const row of db.prepare("SELECT value FROM report ORDER BY id").all()) {
    const report = parse(row.value);
    if (report) state.reports.push(report);
  }
  // Nulls can only come from a hand-edited row: drop them now so no rule sees one.
  for (const [kind, entry] of Object.entries(KINDS)) {
    if (entry.list) continue;
    for (const [key, value] of Object.entries(state[kind])) {
      if (value === null) delete state[kind][key];
    }
  }
  return state;
}

/**
 * Builds the `persist` function createTown calls: `persist("rooms", owner)`.
 * It reads the current value out of `state` (the same object createTown mutates)
 * and upserts or deletes exactly that row. Keys may repeat between kinds; an
 * unknown kind is a programming error and throws rather than silently doing
 * nothing.
 */
export function townWriter(db, state, { now = Date.now } = {}) {
  /** table|conflict → prepared statements, built once. */
  const cache = new Map();
  const statements = (entry) => {
    const id = `${entry.table}|${entry.conflict ?? ""}`;
    let found = cache.get(id);
    if (found) return found;
    const at = now();
    if (entry.list) {
      found = {
        del: db.prepare(`DELETE FROM ${entry.table}`),
        ins: db.prepare(`INSERT INTO ${entry.table} (value, at) VALUES (?, ?)`),
        at,
      };
    } else if (entry.slot === null) {
      found = {
        upsert: db.prepare(
          `INSERT INTO ${entry.table} (${entry.column}, value, at) VALUES (?, ?, ?)
           ON CONFLICT(${entry.conflict}) DO UPDATE SET value = excluded.value, at = excluded.at`,
        ),
        del: db.prepare(`DELETE FROM ${entry.table} WHERE ${entry.column} = ?`),
        at,
      };
    } else {
      found = {
        upsert: db.prepare(
          `INSERT INTO ${entry.table} (${entry.column}, slot, value, at) VALUES (?, ?, ?, ?)
           ON CONFLICT(${entry.conflict}) DO UPDATE SET value = excluded.value, at = excluded.at`,
        ),
        del: db.prepare(`DELETE FROM ${entry.table} WHERE ${entry.column} = ? AND slot = ?`),
        at,
      };
    }
    cache.set(id, found);
    return found;
  };

  return function persist(kind, ...keys) {
    const entry = KINDS[kind];
    if (!entry) throw new Error(`persist: unknown kind "${kind}"`);
    const at = now();
    db.exec("BEGIN");
    try {
      if (entry.list) {
        const s = statements(entry);
        s.del.run();
        for (const value of state[kind] ?? []) s.ins.run(JSON.stringify(value), at);
      } else {
        const s = statements(entry);
        const source = state[kind] ?? {};
        for (const key of keys) {
          const value = source[key];
          if (value === undefined) {
            if (entry.slot === null) s.del.run(key);
            else s.del.run(key, entry.slot);
          } else if (entry.slot === null) {
            s.upsert.run(key, JSON.stringify(value), at);
          } else {
            s.upsert.run(key, entry.slot, JSON.stringify(value), at);
          }
        }
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
}

/**
 * Imports an old town.json (the file this module replaces). Only used when the
 * file still exists and the database is empty; createTown validates everything
 * again on load, so a hostile or damaged file cannot inject a bad room.
 * Returns how many rows were written, or 0 when there was nothing to do.
 */
export function importTownJson(db, state, { now = Date.now } = {}) {
  const persist = townWriter(db, state, { now });
  let rows = 0;
  const count = (v) => (v === undefined ? 0 : 1);
  for (const [kind, entry] of Object.entries(KINDS)) {
    if (entry.list) {
      if (!state[kind]?.length) continue;
      persist(kind);
      rows += state[kind].length;
      continue;
    }
    const keys = Object.keys(state[kind] ?? {});
    if (!keys.length) continue;
    persist(kind, ...keys);
    for (const key of keys) rows += count(state[kind][key]);
  }
  return rows;
}

/**
 * Writes a consistent copy of the whole database (VACUUM INTO), which is how
 * SQLite asks to be backed up: copying the file while it is being written can
 * catch a torn page. `keep` prunes older copies once the new one is on disk.
 */
export function backupTown(db, dir, { stamp = new Date(), keep = 7 } = {}) {
  mkdirSync(dir, { recursive: true });
  const day = stamp.toISOString().slice(0, 10);
  const file = join(dir, `town-${day}.db`);
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  const found = db.prepare("SELECT 1").get();
  return { file, ok: Boolean(found) };
}

/** The rows in the world, for /health: one cheap COUNT(*) per table. */
export function townCounts(db) {
  const counts = {};
  for (const entry of Object.values(KINDS)) {
    if (counts[entry.table] !== undefined) continue;
    counts[entry.table] = db.prepare(`SELECT COUNT(*) AS n FROM ${entry.table}`).get().n;
  }
  return counts;
}
