/**
 * Anonymous usage counts (the operator's dashboard, /tableau).
 *
 * Per day, only totals: page visits, accounts created, listens started,
 * seconds listened, accounts active, and how often each page and each track
 * was opened. No address, no IP, no cookie, nothing that tells one visitor
 * from another is kept: an active account is held only as a short hash, in
 * memory, for the current day, so it is counted once.
 *
 *   POST /count { kind: "visit", page, ref? } a page opened (path only); `ref`, on the
 *                                             first page of a visit, says where it came from
 *                                             (a site name such as "x.com", never a full address)
 *               { kind: "account" }           an account created
 *               { kind: "prompt" }            the account window opened by a listen
 *               { kind: "promptOk" }          ... and an account was then opened
 *               { kind: "walletOpen" }        the account/wallet window opened
 *               { kind: "walletStep", step }  which step of that window was shown (a short name)
 *               { kind: "walletAccount" }     an account/wallet created from that window
 *               { kind: "walletSecured", method } ... and secured (passkey, nocode or words)
 *               { kind: "listen", track }     a listen started
 *               { kind: "seconds", n }        seconds listened (batched)
 *
 * Pure rules only (no I/O), shared by gateway/server.mjs and its tests.
 */
import { createHash } from "node:crypto";

/** Days of counts kept. */
export const USAGE_DAYS = 400;
/** Distinct pages or tracks kept per day: past that, new ones are not counted. */
export const MAX_KEYS = 500;

const PAGE = /^\/[a-z0-9/_-]{0,80}$/;
const TRACK = /^[A-Za-z0-9:._-]{1,100}$/;
const REF = /^[a-z0-9.-]{1,60}$/;
/** A step of the account window, by short name only (never what was typed). */
const WALLET_STEP = /^[a-z][a-z-]{0,19}$/;
const SECURED_BY = ["passkey", "nocode", "words"];

export const emptyDay = () => ({
  visits: 0,
  accounts: 0,
  listens: 0,
  seconds: 0,
  active: 0,
  prompts: 0,
  promptsOk: 0,
  walletOpens: 0,
  walletAccounts: 0,
  walletSecured: 0,
  pages: {},
  tracks: {},
  refs: {},
  walletSteps: {},
  walletSecuredBy: {},
});

function bump(map, key, n = 1) {
  if (key in map || Object.keys(map).length < MAX_KEYS) map[key] = (map[key] ?? 0) + n;
}

/** The day's counts after `body`, or an error message for a malformed count. */
export function applyCount(day, body) {
  const kind = String(body?.kind ?? "");
  if (kind === "visit") {
    const page = String(body.page ?? "").toLowerCase().replace(/\/+$/, "") || "/";
    if (!PAGE.test(page)) return "Page invalide.";
    const ref = body.ref == null ? null : String(body.ref).toLowerCase();
    if (ref !== null && !REF.test(ref)) return "Provenance invalide.";
    day.visits++;
    bump(day.pages, page);
    if (ref) bump((day.refs ??= {}), ref);
    return null;
  }
  if (kind === "account") {
    day.accounts++;
    return null;
  }
  if (kind === "prompt" || kind === "promptOk") {
    if (kind === "prompt") day.prompts = (day.prompts ?? 0) + 1;
    else day.promptsOk = (day.promptsOk ?? 0) + 1;
    return null;
  }
  if (kind === "walletOpen") {
    day.walletOpens = (day.walletOpens ?? 0) + 1;
    return null;
  }
  if (kind === "walletStep") {
    const step = String(body.step ?? "");
    if (!WALLET_STEP.test(step)) return "Étape invalide.";
    day.walletSteps ??= {};
    bump(day.walletSteps, step);
    return null;
  }
  if (kind === "walletAccount") {
    day.walletAccounts = (day.walletAccounts ?? 0) + 1;
    return null;
  }
  if (kind === "walletSecured") {
    const method = String(body.method ?? "");
    if (!SECURED_BY.includes(method)) return "Méthode invalide.";
    day.walletSecured = (day.walletSecured ?? 0) + 1;
    day.walletSecuredBy ??= {};
    bump(day.walletSecuredBy, method);
    return null;
  }
  if (kind === "listen") {
    const track = String(body.track ?? "");
    if (!TRACK.test(track)) return "Titre invalide.";
    day.listens++;
    bump(day.tracks, track);
    return null;
  }
  if (kind === "seconds") {
    const n = Number(body.n);
    if (!Number.isInteger(n) || n < 1 || n > 900) return "Durée invalide.";
    day.seconds += n;
    return null;
  }
  return "Compteur inconnu.";
}

/** Short, one-way tag of an account: enough to count it once a day, not to name it. */
export const accountTag = (account) => createHash("sha256").update(`kasette:active:${account}`).digest("hex").slice(0, 16);

/** Drops the days older than USAGE_DAYS. */
export function pruneUsage(usage, now = Date.now()) {
  const keep = new Date(now - USAGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const d of Object.keys(usage)) if (d < keep) delete usage[d];
}
