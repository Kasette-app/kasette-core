/**
 * Community (roadmap, phase 10, stage 1 "Fondations"), simulated in this
 * browser: profiles, following accounts, compilations with a visibility,
 * comments on tracks (optional timestamp, one level of replies), blocking
 * and reporting. Social data stays off-chain.
 *
 * Visibility and blocking rules live here, not in the interface: a public
 * read never returns a private compilation, nor anything from a blocked
 * account. A real backend will enforce the same rules server side.
 */

import type { ProfileBackground, ProfileLink } from "./publicProfiles";
import { tr } from "@/lib/i18n";

export type ProfileKind = "listener" | "artist";

export type Profile = {
  id: string;
  /** Unique pseudonym, lowercase. */
  handle: string;
  displayName: string;
  bio: string;
  kind: ProfileKind;
  /** Catalogue artist the profile speaks for (artist profiles). */
  artistId?: string;
  hue: number;
  /** Small profile photo (data URL), also published with the public profile. */
  photo?: string;
  /** Where to find the artist (https links), also published with the public profile. */
  links?: ProfileLink[];
  /** The page's background, also published with the public profile. */
  background?: ProfileBackground;
  /**
   * The wallet this local profile belongs to (set on creation or when an
   * older profile made before wallets existed is adopted). A profile with an
   * owner never shows under another wallet, nor after disconnecting: it waits
   * in this browser for the same wallet to come back.
   */
  owner?: string;
};

export type Visibility = "public" | "unlisted" | "private";

export type Compilation = {
  id: string;
  authorId: string;
  title: string;
  note: string;
  dedication?: string;
  trackIds: string[];
  visibility: Visibility;
  createdAt: number;
  updatedAt: number;
};

export type Comment = {
  id: string;
  trackId: string;
  authorId: string;
  text: string;
  /** Seconds into the track, when the comment is anchored to a moment. */
  at?: number;
  /** One level of replies: a reply points to a top-level comment. */
  replyTo?: string;
  /** Public comment from the chain (phase 13): pseudonym and wallet of its author. */
  chain?: { name: string; wallet: string };
  /** Emoji reactions: emoji → profiles who reacted with it (one each). */
  reactions?: Record<string, string[]>;
  createdAt: number;
};

/** Reactions offered on comments; one per person and per emoji. */
export const REACTIONS = ["❤️", "🔥", "👏", "😂", "😮", "🎧"] as const;

export type Report = { id: string; reporterId: string; target: { kind: "comment" | "profile" | "compilation"; id: string }; reason: string; createdAt: number };

/** A deliberate recommendation: never derived from likes or listening. */
export type Recommendation = { id: string; authorId: string; target: { kind: "track" | "compilation"; id: string }; note: string; createdAt: number };

/**
 * A post in an artist's notebook. "circle" posts are for holders of the
 * artist's circle tokens (phase 9 rule): others get the post without its
 * text or media.
 */
export type NotebookPost = {
  id: string;
  authorId: string;
  title?: string;
  text: string;
  trackId?: string;
  visibility: "public" | "circle";
  /** Circle tokens to hold for a circle post (whole units, string). */
  minTokens?: string;
  createdAt: number;
};

/** A notebook post as a given viewer may see it. */
export type NotebookView = NotebookPost & { locked: boolean };

export type FeedItem =
  | { kind: "compilation"; at: number; authorId: string; compilation: Compilation }
  | { kind: "recommendation"; at: number; authorId: string; recommendation: Recommendation }
  | { kind: "post"; at: number; authorId: string; post: NotebookView };

export type NotificationCategory = "reply" | "follower" | "artist" | "circle";
export type Notification = { category: NotificationCategory; at: number; text: string; href: string; count: number };

export const FEED_PAGE = 10;

type Store = {
  meId: string;
  profiles: Profile[];
  follows: [string, string][];
  blocks: [string, string][];
  compilations: Compilation[];
  comments: Comment[];
  reports: Report[];
  recommendations: Recommendation[];
  posts: NotebookPost[];
  /** Follow dates, for "new follower" notifications. */
  followedAt: Record<string, number>;
  /** When the listener last opened the notifications. */
  notificationsSeenAt: number;
  /** Notification categories the listener turned off. */
  mutedCategories: NotificationCategory[];
};

export class CommunityError extends Error {
  constructor(
    readonly code: "INVALID" | "TAKEN" | "NOT_FOUND" | "FORBIDDEN" | "BLOCKED",
    message: string,
  ) {
    super(message);
  }
}

const KEY = "kasette.mock.community";
/** Comments from the chain (phase 13), kept in memory; set by the chain comments store. */
let chainComments: Comment[] = [];
/**
 * The wallet in use right now, told by the session store. Not persisted: on a
 * fresh page an owned profile stays hidden until the session confirms its
 * wallet, so a reload never shows someone else's profile.
 */
let activeWallet: string | null = null;

export const LIMITS = { handle: 24, displayName: 40, bio: 280, title: 80, note: 500, comment: 500, compilationTracks: 100 } as const;

/** Simulated people already there, so the community is not empty. */
const SEED_PROFILES: Profile[] = [
  { id: "u-lea", handle: "lea", displayName: "Léa", bio: "Jazz le matin, glitch le soir.", kind: "listener", hue: 320 },
  { id: "u-sam", handle: "sam-crate", displayName: "Sam", bio: "Je fouille les bacs du catalogue libre.", kind: "listener", hue: 40 },
  { id: "u-ketsa", handle: "ketsa", displayName: "Ketsa", bio: "Producteur, guitares et boucles chaudes.", kind: "artist", artistId: "ar-ketsa", hue: 200 },
];

function seed(): Store {
  const now = Date.UTC(2026, 9, 30);
  return {
    meId: "",
    profiles: SEED_PROFILES.map((p) => ({ ...p })),
    follows: [["u-sam", "u-ketsa"]],
    blocks: [],
    compilations: [
      {
        id: "c-sam-dimanche",
        authorId: "u-sam",
        title: "Dimanche lent",
        note: "Pour un café qui refroidit trop vite.",
        dedication: "Pour Léa",
        trackIds: ["tr-km-deep-haze", "tr-ketsa-happy-soul"],
        visibility: "public",
        createdAt: now,
        updatedAt: now,
      },
      { id: "c-sam-brouillon", authorId: "u-sam", title: "Brouillon", note: "", trackIds: [], visibility: "private", createdAt: now, updatedAt: now },
    ],
    comments: [{ id: "cm-1", trackId: "tr-ketsa-happy-soul", authorId: "u-lea", text: "Cette guitare, à 0:42 !", at: 42, createdAt: now }],
    reports: [],
    recommendations: [{ id: "rc-lea-1", authorId: "u-lea", target: { kind: "track", id: "tr-km-deep-haze" }, note: "Pour les matins brumeux.", createdAt: now + 3600_000 }],
    posts: [
      { id: "nb-ketsa-1", authorId: "u-ketsa", title: "En studio", text: "Je retravaille les guitares du prochain album. Premiers essais la semaine prochaine.", visibility: "public", createdAt: now + 7200_000 },
      {
        id: "nb-ketsa-2",
        authorId: "u-ketsa",
        title: "Pour le cercle",
        text: "La maquette de « Morning Rituals » est dans les coulisses : dites-moi ce que vous en pensez.",
        trackId: "tr-ketsa-happy-soul",
        visibility: "circle",
        minTokens: "1",
        createdAt: now + 10800_000,
      },
    ],
    followedAt: {},
    notificationsSeenAt: 0,
    mutedCategories: [],
  };
}

function read(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...seed(), ...(JSON.parse(raw) as Partial<Store>) } : seed();
  } catch {
    return seed();
  }
}

function write(s: Store) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}

const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const clean = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

/** Whether `a` blocked `b` or `b` blocked `a`: neither sees the other's contributions. */
function blockedBetween(s: Store, a: string, b: string) {
  return s.blocks.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function need<T>(x: T | undefined, what: string): T {
  if (!x) throw new CommunityError("NOT_FOUND", `${what} introuvable.`);
  return x;
}

export const community = {
  // ---------- profiles ----------

  me(): Profile | null {
    const s = read();
    const me = s.profiles.find((p) => p.id === s.meId) ?? null;
    // A profile tied to a wallet shows only under that wallet.
    if (me?.owner && me.owner !== activeWallet) return null;
    return me;
  },

  /**
   * Follows the wallet in use (session store): picks the profile that belongs
   * to it, adopts a profile made before any wallet, and closes the profile on
   * disconnect without deleting it. Returns true when what `me()` shows
   * changed, so views can re-render.
   */
  setWallet(address: string | null): boolean {
    const s = read();
    const before = s.meId;
    const current = s.profiles.find((p) => p.id === s.meId);
    let next = before;
    if (address) {
      const mine = s.profiles.find((p) => p.owner === address);
      if (mine) next = mine.id;
      else if (current && !current.owner) {
        // A profile made before wallets existed belongs to this one now.
        current.owner = address;
        next = current.id;
      } else next = "";
    } else {
      next = current && !current.owner ? current.id : "";
    }
    const changed = activeWallet !== address || next !== before;
    activeWallet = address;
    if (changed) {
      s.meId = next;
      write(s);
    }
    return changed;
  },

  /** Creates the listener's own profile (pseudonym unique, wallet never shown). */
  createMe(input: { handle: string; displayName: string; bio?: string }): Profile {
    const s = read();
    const handle = input.handle.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,24}$/.test(handle)) throw new CommunityError("INVALID", tr("err.username2To24"));
    if (s.profiles.some((p) => p.handle === handle)) throw new CommunityError("TAKEN", tr("err.thisUsernameIsAlready"));
    const displayName = clean(input.displayName, LIMITS.displayName);
    if (!displayName) throw new CommunityError("INVALID", tr("err.displayNameRequired"));
    const me: Profile = { id: uid("u"), handle, displayName, bio: clean(input.bio ?? "", LIMITS.bio), kind: "listener", hue: Math.floor(Math.random() * 360), ...(activeWallet ? { owner: activeWallet } : {}) };
    s.profiles.push(me);
    s.meId = me.id;
    write(s);
    return me;
  },

  /** Changes the listener's own pseudonym (display name), bio, photo or page links. */
  updateMe(change: { displayName?: string; bio?: string; photo?: string | null; links?: ProfileLink[]; background?: ProfileBackground | null }): Profile {
    const s = read();
    const me = need(s.profiles.find((p) => p.id === s.meId), tr("err.profile"));
    // A profile made before wallets existed joins the wallet that edits it.
    if (!me.owner && activeWallet) me.owner = activeWallet;
    if (change.displayName !== undefined) {
      const displayName = clean(change.displayName, LIMITS.displayName);
      if (!displayName) throw new CommunityError("INVALID", tr("err.usernameRequired"));
      me.displayName = displayName;
    }
    if (change.bio !== undefined) me.bio = clean(change.bio, LIMITS.bio);
    if (change.photo === null) delete me.photo;
    else if (change.photo) me.photo = change.photo;
    if (change.links !== undefined) {
      if (change.links.length > 0) me.links = change.links;
      else delete me.links;
    }
    if (change.background === null) delete me.background;
    else if (change.background) me.background = change.background;
    write(s);
    return me;
  },

  profile(handleOrId: string): Profile | null {
    return read().profiles.find((p) => p.handle === handleOrId || p.id === handleOrId) ?? null;
  },

  // ---------- following and blocking ----------

  isFollowing: (followerId: string, targetId: string) => read().follows.some(([a, b]) => a === followerId && b === targetId),
  followers: (id: string) => read().follows.filter(([, b]) => b === id).length,
  following: (id: string) => read().follows.filter(([a]) => a === id).map(([, b]) => b),

  follow(followerId: string, targetId: string, on: boolean) {
    const s = read();
    if (followerId === targetId) throw new CommunityError("INVALID", tr("err.youCanTFollow"));
    if (on && blockedBetween(s, followerId, targetId)) throw new CommunityError("BLOCKED", tr("err.notPossibleThereS"));
    s.follows = s.follows.filter(([a, b]) => !(a === followerId && b === targetId));
    if (on) {
      s.follows.push([followerId, targetId]);
      s.followedAt[`${followerId}>${targetId}`] = Date.now();
    }
    write(s);
  },

  isBlocked: (blockerId: string, targetId: string) => read().blocks.some(([a, b]) => a === blockerId && b === targetId),

  /** Blocking also removes the follows between both accounts. */
  block(blockerId: string, targetId: string, on: boolean) {
    const s = read();
    if (blockerId === targetId) throw new CommunityError("INVALID", tr("err.youCanTBlock"));
    s.blocks = s.blocks.filter(([a, b]) => !(a === blockerId && b === targetId));
    if (on) {
      s.blocks.push([blockerId, targetId]);
      s.follows = s.follows.filter(([a, b]) => !((a === blockerId && b === targetId) || (a === targetId && b === blockerId)));
    }
    write(s);
  },

  report(reporterId: string, target: Report["target"], reason: string): Report {
    const s = read();
    const r: Report = { id: uid("r"), reporterId, target, reason: clean(reason, 200) || tr("err.notStated"), createdAt: Date.now() };
    s.reports.push(r);
    write(s);
    return r;
  },

  // ---------- compilations ----------

  /**
   * Compilations of `authorId` as `viewerId` may see them: the author sees
   * everything; others see public ones only (unlisted ones are reachable by
   * link, never listed); nothing across a block.
   */
  compilationsOf(authorId: string, viewerId: string | null): Compilation[] {
    const s = read();
    if (viewerId && viewerId !== authorId && blockedBetween(s, viewerId, authorId)) return [];
    return s.compilations
      .filter((c) => c.authorId === authorId && (viewerId === authorId || c.visibility === "public"))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },

  /** One compilation by link: public and unlisted for anyone, private for its author only. */
  compilation(id: string, viewerId: string | null): Compilation | null {
    const s = read();
    const c = s.compilations.find((x) => x.id === id);
    if (!c) return null;
    if (c.visibility === "private" && c.authorId !== viewerId) return null;
    if (viewerId && viewerId !== c.authorId && blockedBetween(s, viewerId, c.authorId)) return null;
    return c;
  },

  saveCompilation(authorId: string, input: Partial<Omit<Compilation, "authorId" | "createdAt" | "updatedAt">> & { id?: string }): Compilation {
    const s = read();
    const existing = input.id ? s.compilations.find((c) => c.id === input.id) : undefined;
    if (existing && existing.authorId !== authorId) throw new CommunityError("FORBIDDEN", tr("err.onlyTheAuthorCan"));
    const title = clean(input.title ?? existing?.title ?? "", LIMITS.title);
    if (!title) throw new CommunityError("INVALID", tr("err.titleRequired"));
    const trackIds = [...new Set(input.trackIds ?? existing?.trackIds ?? [])].slice(0, LIMITS.compilationTracks);
    const now = Date.now();
    const c: Compilation = {
      id: existing?.id ?? uid("c"),
      authorId,
      title,
      note: clean(input.note ?? existing?.note ?? "", LIMITS.note),
      dedication: clean(input.dedication ?? existing?.dedication ?? "", LIMITS.title) || undefined,
      trackIds,
      visibility: input.visibility ?? existing?.visibility ?? "private",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    s.compilations = [...s.compilations.filter((x) => x.id !== c.id), c];
    write(s);
    return c;
  },

  deleteCompilation(authorId: string, id: string) {
    const s = read();
    const c = need(s.compilations.find((x) => x.id === id), "Compilation");
    if (c.authorId !== authorId) throw new CommunityError("FORBIDDEN", tr("err.onlyTheAuthorCan2"));
    s.compilations = s.compilations.filter((x) => x.id !== id);
    write(s);
  },

  // ---------- comments ----------

  /** Public comments read from the chain (phase 13), shown with the local ones. */
  /** Public comments written by `wallet`, newest first. */
  chainCommentsBy(wallet: string): Comment[] {
    return chainComments.filter((c) => c.chain?.wallet === wallet).sort((a, b) => b.createdAt - a.createdAt);
  },

  setChainComments(list: Comment[]) {
    chainComments = list;
  },

  /** Comments of a track, oldest first, without the ones across a block for `viewerId`. */
  comments(trackId: string, viewerId: string | null): Comment[] {
    const s = read();
    return [...s.comments, ...chainComments]
      .filter((c) => c.trackId === trackId && !(viewerId && blockedBetween(s, viewerId, c.authorId)))
      .sort((a, b) => a.createdAt - b.createdAt);
  },

  addComment(authorId: string, input: { trackId: string; text: string; at?: number; replyTo?: string }): Comment {
    const s = read();
    const text = clean(input.text, LIMITS.comment);
    if (!text) throw new CommunityError("INVALID", tr("err.emptyComment"));
    let replyTo: string | undefined;
    if (input.replyTo) {
      const parent = need(s.comments.find((c) => c.id === input.replyTo), "Commentaire");
      if (blockedBetween(s, authorId, parent.authorId)) throw new CommunityError("BLOCKED", tr("err.canTReplyThere"));
      // One level only: a reply to a reply attaches to the top-level comment.
      replyTo = parent.replyTo ?? parent.id;
    }
    const at = input.at !== undefined && Number.isFinite(input.at) && input.at >= 0 ? Math.floor(input.at) : undefined;
    const c: Comment = { id: uid("cm"), trackId: input.trackId, authorId, text, ...(at !== undefined && { at }), ...(replyTo && { replyTo }), createdAt: Date.now() };
    s.comments.push(c);
    write(s);
    return c;
  },

  /** Adds or removes `emoji` from `userId` on a comment (toggle); not across a block. */
  toggleReaction(userId: string, commentId: string, emoji: string): Comment {
    const s = read();
    const c = need(s.comments.find((x) => x.id === commentId) ?? chainComments.find((x) => x.id === commentId), "Commentaire");
    if (!(REACTIONS as readonly string[]).includes(emoji)) throw new CommunityError("INVALID", tr("err.unknownReaction"));
    if (blockedBetween(s, userId, c.authorId)) throw new CommunityError("BLOCKED", tr("err.canTReactThere"));
    const who = new Set(c.reactions?.[emoji] ?? []);
    if (who.has(userId)) who.delete(userId);
    else who.add(userId);
    c.reactions = { ...c.reactions, [emoji]: [...who] };
    if (who.size === 0) delete c.reactions[emoji];
    write(s);
    return c;
  },

  deleteComment(authorId: string, id: string) {
    const s = read();
    const c = need(s.comments.find((x) => x.id === id), "Commentaire");
    if (c.authorId !== authorId) throw new CommunityError("FORBIDDEN", tr("err.onlyTheAuthorCan3"));
    s.comments = s.comments.filter((x) => x.id !== id && x.replyTo !== id);
    write(s);
  },

  // ---------- recommendations ----------

  recommend(authorId: string, target: Recommendation["target"], note: string): Recommendation {
    const s = read();
    const r: Recommendation = { id: uid("rc"), authorId, target, note: clean(note, 140), createdAt: Date.now() };
    s.recommendations.push(r);
    write(s);
    return r;
  },

  recommendationsOf: (authorId: string) => read().recommendations.filter((r) => r.authorId === authorId).sort((a, b) => b.createdAt - a.createdAt),

  // ---------- artist notebook ----------

  /** An artist's notebook as `viewerId` (holding `circleTokens` of this artist) may see it. */
  notebook(authorId: string, viewerId: string | null, circleTokens: bigint): NotebookView[] {
    const s = read();
    if (viewerId && viewerId !== authorId && blockedBetween(s, viewerId, authorId)) return [];
    return s.posts
      .filter((p) => p.authorId === authorId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((p) => viewPost(p, viewerId === authorId || p.visibility === "public" || circleTokens >= BigInt(p.minTokens ?? "1")));
  },

  publishPost(authorId: string, input: { title?: string; text: string; trackId?: string; visibility: NotebookPost["visibility"]; minTokens?: string }): NotebookPost {
    const s = read();
    const author = need(s.profiles.find((p) => p.id === authorId), tr("err.profile"));
    if (author.kind !== "artist") throw new CommunityError("FORBIDDEN", tr("err.theNotebookIsFor"));
    const text = clean(input.text, LIMITS.note);
    if (!text) throw new CommunityError("INVALID", tr("err.emptyPost"));
    const post: NotebookPost = {
      id: uid("nb"),
      authorId,
      title: clean(input.title ?? "", LIMITS.title) || undefined,
      text,
      trackId: input.trackId,
      visibility: input.visibility,
      ...(input.visibility === "circle" && { minTokens: input.minTokens && /^[1-9]\d*$/.test(input.minTokens) ? input.minTokens : "1" }),
      createdAt: Date.now(),
    };
    s.posts.push(post);
    write(s);
    return post;
  },

  // ---------- feed ----------

  /**
   * Chronological feed of the accounts `viewerId` follows: their public
   * compilations, recommendations and notebook posts. Paged, newest first;
   * nothing ranked by purchases or tokens, nothing from a block.
   */
  feed(viewerId: string, page: number, circleTokensOf: (artistAuthorId: string) => bigint): { items: FeedItem[]; hasMore: boolean } {
    const s = read();
    const followed = s.follows.filter(([a]) => a === viewerId).map(([, b]) => b).filter((b) => !blockedBetween(s, viewerId, b));
    const items: FeedItem[] = [
      ...s.compilations
        .filter((c) => followed.includes(c.authorId) && c.visibility === "public")
        .map((c) => ({ kind: "compilation" as const, at: c.updatedAt, authorId: c.authorId, compilation: c })),
      ...s.recommendations.filter((r) => followed.includes(r.authorId)).map((r) => ({ kind: "recommendation" as const, at: r.createdAt, authorId: r.authorId, recommendation: r })),
      ...s.posts
        .filter((p) => followed.includes(p.authorId))
        .map((p) => ({
          kind: "post" as const,
          at: p.createdAt,
          authorId: p.authorId,
          post: viewPost(p, p.visibility === "public" || circleTokensOf(p.authorId) >= BigInt(p.minTokens ?? "1")),
        })),
    ].sort((a, b) => b.at - a.at);
    const end = (page + 1) * FEED_PAGE;
    return { items: items.slice(0, end), hasMore: items.length > end };
  },

  // ---------- notifications ----------

  /**
   * Internal notifications of `userId`, similar ones grouped ("3 nouveaux
   * abonnés"), muted categories left out. No push, no e-mail, no sound.
   */
  notifications(userId: string): { items: Notification[]; unread: number } {
    const s = read();
    const mine = new Set(s.comments.filter((c) => c.authorId === userId).map((c) => c.id));
    const name = (id: string) => s.profiles.find((p) => p.id === id)?.displayName ?? "?";
    const groups: Notification[] = [];
    const add = (category: NotificationCategory, at: number, text: (n: number) => string, href: string) => {
      if (s.mutedCategories.includes(category)) return;
      const g = groups.find((x) => x.category === category && x.href === href);
      if (g) {
        g.count += 1;
        g.at = Math.max(g.at, at);
        g.text = text(g.count);
      } else groups.push({ category, at, text: text(1), href, count: 1 });
    };
    for (const c of s.comments) {
      if (c.replyTo && mine.has(c.replyTo) && c.authorId !== userId && !blockedBetween(s, userId, c.authorId)) {
        add("reply", c.createdAt, (n) => (n > 1 ? tr("err.repliesToYourComments", { a: n }) : tr("err.repliedToYourComment", { a: name(c.authorId) })), "/communaute");
      }
    }
    for (const [a, b] of s.follows) {
      if (b === userId && !blockedBetween(s, userId, a)) {
        add("follower", s.followedAt[`${a}>${b}`] ?? 0, (n) => (n > 1 ? tr("err.newFollowers", { a: n }) : `${name(a)} te suit`), "/communaute");
      }
    }
    const followed = s.follows.filter(([a]) => a === userId).map(([, b]) => b);
    for (const p of s.posts.filter((x) => followed.includes(x.authorId))) {
      const author = s.profiles.find((x) => x.id === p.authorId);
      add(
        p.visibility === "circle" ? "circle" : "artist",
        p.createdAt,
        (n) => (n > 1 ? tr("err.postsFrom", { a: n, b: author?.displayName ?? "" }) : `${author?.displayName} : ${p.title ?? tr("err.newPostFallback")}`),
        `/communaute?u=${author?.handle ?? ""}`,
      );
    }
    const items = groups.sort((a, b) => b.at - a.at);
    return { items, unread: items.filter((n) => n.at > s.notificationsSeenAt).length };
  },

  markNotificationsSeen() {
    const s = read();
    s.notificationsSeenAt = Date.now();
    write(s);
  },

  setCategoryMuted(category: NotificationCategory, muted: boolean) {
    const s = read();
    s.mutedCategories = s.mutedCategories.filter((c) => c !== category);
    if (muted) s.mutedCategories.push(category);
    write(s);
  },

  mutedCategories: () => read().mutedCategories,
};

/** A circle post for someone without access keeps its title, not its text or media. */
function viewPost(p: NotebookPost, open: boolean): NotebookView {
  return open ? { ...p, locked: false } : { ...p, text: "", trackId: undefined, locked: true };
}
