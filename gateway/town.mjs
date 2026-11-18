/**
 * K7 Town: the square where listeners' K7s meet, and each one's room.
 *
 * A browser opens a WebSocket on /town and first proves its account:
 *   { t: "hello", message: "kasette:town:1:<time>", signature, publicKey }
 * (checked by server.mjs like every signed request). After that the node
 * trusts the connection: nothing else is signed.
 *
 * Kept on disk (town.json): each account's K7 (name, colours, hat), its room
 * (theme, furniture, music) and friendships. Kept in memory only, and gone
 * when people leave: who is where, positions, emotes and what is said.
 *
 * This file is the rules alone (no socket, no disk), shared with its tests.
 * The floor plans live in the site (src/lib/town/world.ts): the node only
 * checks that a position is on the floor.
 */

/** Floor tiles per side. */
export const PLAZA_N = 10;
export const ROOM_N = 7;
/** Where a K7 appears; the site's tests check these tiles are free. */
export const PLAZA_SPAWN = [[9, 9], [8, 9], [9, 8], [7, 9], [9, 7], [8, 8]];
export const ROOM_SPAWN = [[6, 6], [5, 6], [6, 5]];
export const PLAZA_MAX = 40;
export const ROOM_MAX = 12;

export const SHELLS = 8;
export const PATTERNS = ["plain", "stripes", "dots", "checker", "plaid", "holo"];
export const HEADS = ["none", "beanie", "cap", "bucket", "beret", "headband", "flowers", "cowboy", "crown", "halo"];
export const EMOTES = ["hello", "dance", "heart", "surprise", "sleep", "laugh"];
/** What a K7 is doing where it stands ("" = just standing). */
export const ACTIONS = ["", "sit", "dance", "jump", "watch", "sing", "drink", "sleep"];
export const THEMES = ["lofi", "neon", "jungle", "retro", "space"];
export const ITEMS = ["bed", "plant", "poster", "speaker", "armchair", "rug", "jukebox"];
export const NAME_MAX = 16;
export const SAY_MAX = 80;
export const MUSIC_MAX = 30;
export const FRIENDS_MAX = 200;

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

export const defaultRoom = () => ({
  theme: "lofi",
  items: [{ k: "bed", i: 1, j: 1 }, { k: "rug", i: 3, j: 3 }, { k: "speaker", i: 5, j: 0 }, { k: "plant", i: 0, j: 5 }],
  music: null,
  since: 0,
});

/** A room as its owner arranged it (one piece of each kind at most), or null. */
export function cleanRoom(r) {
  if (!r || typeof r !== "object" || !THEMES.includes(r.theme) || !Array.isArray(r.items) || r.items.length > ITEMS.length) return null;
  const items = [];
  const seen = new Set();
  const taken = new Set();
  for (const it of r.items) {
    const i = int(it?.i, 0, ROOM_N - 1);
    const j = int(it?.j, 0, ROOM_N - 1);
    if (!ITEMS.includes(it?.k) || seen.has(it.k) || i === null || j === null) return null;
    // A rug lies under the rest; two pieces of furniture never share a tile.
    if (it.k !== "rug" && it.k !== "poster") {
      // The tiles where visitors appear stay free.
      if (taken.has(`${i},${j}`) || ROOM_SPAWN.some(([a, b]) => a === i && b === j)) return null;
      taken.add(`${i},${j}`);
    }
    seen.add(it.k);
    items.push({ k: it.k, i, j });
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
  return { theme: r.theme, items, music };
}

const sameMusic = (a, b) => JSON.stringify(a?.ids ?? null) === JSON.stringify(b?.ids ?? null);

/**
 * @param state   { pets, rooms, friends } as read from disk (mutated in place)
 * @param persist called after every change worth keeping
 * @param now     clock, for the tests
 */
export function createTown({ state = {}, persist = () => {}, now = Date.now } = {}) {
  state.pets ??= {};
  state.rooms ??= {};
  /** "<asker>|<asked>" → { at, ok } */
  state.friends ??= {};

  /** account → session */
  const online = new Map();
  /** place → Set of accounts ("plaza" or "room:<owner>") */
  const places = new Map();

  const roomOf = (owner) => state.rooms[owner] ?? defaultRoom();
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
  /** Tells `account`'s friends who are connected where it is now (null: gone). */
  const tellFriends = (account) => {
    const s = online.get(account);
    const where = s ? (s.place ?? "") : null;
    for (const id of linksOf(account)) if (friends(account, id)) tell(id, { t: "friend", id: account, where });
  };
  const sendFriends = (account) => tell(account, { t: "friends", list: friendList(account) });

  function leavePlace(s) {
    if (!s.place) return;
    const set = places.get(s.place);
    set?.delete(s.account);
    if (set && !set.size) places.delete(s.place);
    tellPlace(s.place, { t: "leave", id: s.account });
    s.place = null;
  }

  const fail = (s, code) => s.send(JSON.stringify({ t: "error", code }));

  const handlers = {
    pet(s, m) {
      const pet = cleanPet(m.pet);
      if (!pet) return fail(s, "pet");
      const first = !state.pets[s.account];
      state.pets[s.account] = pet;
      if (first) state.rooms[s.account] ??= { ...defaultRoom() };
      persist();
      s.send(JSON.stringify({ t: "pet", id: s.account, pet, room: roomOf(s.account) }));
      if (s.place) tellPlace(s.place, { t: "pet", id: s.account, pet }, s.account);
    },
    join(s, m) {
      const pet = state.pets[s.account];
      if (!pet) return fail(s, "nopet");
      const place = m.place;
      let owner = null;
      if (place !== "plaza") {
        owner = typeof place === "string" && place.startsWith("room:") ? place.slice(5) : "";
        if (!isAccount(owner) || !state.pets[owner]) return fail(s, "noroom");
        if (owner !== s.account && !friends(owner, s.account)) return fail(s, "notfriend");
      }
      if (s.place === place) return;
      const inside = places.get(place)?.size ?? 0;
      if (inside >= (owner ? ROOM_MAX : PLAZA_MAX)) return fail(s, "full");
      leavePlace(s);
      const spawn = owner ? ROOM_SPAWN : PLAZA_SPAWN;
      const [i, j] = spawn[inside % spawn.length];
      Object.assign(s, { place, i, j, a: "" });
      const who = [...(places.get(place) ?? [])].map((a) => {
        const o = online.get(a);
        return { id: a, pet: state.pets[a], i: o.i, j: o.j, a: o.a };
      });
      if (!places.has(place)) places.set(place, new Set());
      places.get(place).add(s.account);
      s.send(JSON.stringify({ t: "joined", place, i, j, who, ...(owner && { room: roomOf(owner), owner: { id: owner, pet: state.pets[owner] } }), now: now() }));
      tellPlace(place, { t: "enter", id: s.account, pet, i, j }, s.account);
      tellFriends(s.account);
    },
    leave(s) {
      if (!s.place) return;
      leavePlace(s);
      tellFriends(s.account);
    },
    move(s, m) {
      if (!s.place) return;
      const n = s.place === "plaza" ? PLAZA_N : ROOM_N;
      const i = int(m.i, 0, n - 1);
      const j = int(m.j, 0, n - 1);
      const a = ACTIONS.includes(m.a) ? m.a : "";
      if (i === null || j === null) return;
      Object.assign(s, { i, j, a });
      tellPlace(s.place, { t: "move", id: s.account, i, j, a }, s.account);
    },
    emote(s, m) {
      if (!s.place || !EMOTES.includes(m.e)) return;
      tellPlace(s.place, { t: "emote", id: s.account, e: m.e }, s.account);
    },
    say(s, m) {
      if (!s.place) return;
      const text = cleanText(m.text, SAY_MAX);
      if (!text) return;
      if (now() - s.saidAt < 1200) return fail(s, "slow");
      s.saidAt = now();
      tellPlace(s.place, { t: "say", id: s.account, text }, s.account);
    },
    room(s, m) {
      if (!state.pets[s.account]) return fail(s, "nopet");
      const room = cleanRoom(m.room);
      if (!room) return fail(s, "room");
      const before = roomOf(s.account);
      // The music's clock starts when the owner picks it; everyone derives the position from it.
      const saved = { ...room, since: sameMusic(before.music, room.music) ? before.since : room.music ? now() : 0 };
      state.rooms[s.account] = saved;
      persist();
      const msg = { t: "room", owner: s.account, room: saved, now: now() };
      s.send(JSON.stringify(msg));
      tellPlace(`room:${s.account}`, msg, s.account);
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
        // No longer friends: a visitor leaves the other's room.
        for (const [guest, owner] of [[s.account, id], [id, s.account]]) {
          const g = online.get(guest);
          if (g?.place === `room:${owner}`) {
            leavePlace(g);
            g.send(JSON.stringify({ t: "out", code: "notfriend" }));
          }
        }
      } else return fail(s, "friend");
      persist();
      sendFriends(s.account);
      sendFriends(id);
    },
    friends(s) {
      sendFriends(s.account);
    },
    invite(s, m) {
      const id = m.id;
      if (!isAccount(id) || !friends(s.account, id)) return fail(s, "notfriend");
      // Only to the square, or to one's own room (a friend may always enter it).
      if (s.place !== "plaza" && s.place !== `room:${s.account}`) return fail(s, "invite");
      if (!online.has(id)) return fail(s, "offline");
      if (now() - (s.invited.get(id) ?? 0) < 10_000) return fail(s, "slow");
      s.invited.set(id, now());
      tell(id, { t: "invite", from: s.account, pet: state.pets[s.account], place: s.place });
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
      const s = { account, send, close, place: null, i: 0, j: 0, a: "", saidAt: 0, invited: new Map(), tokens: 40, at: now(), dead: false };
      online.set(account, s);
      send(JSON.stringify({ t: "welcome", me: account, pet: state.pets[account] ?? null, room: state.pets[account] ? roomOf(account) : null, friends: friendList(account), now: now() }));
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
