/**
 * Kasette key gateway (roadmap, phase 8). A small server, no dependency but
 * the official Kaspa SDK already served by the site (public/vendor/kaspa).
 *
 * Tracks are encrypted in the artist's browser; this gateway keeps their keys
 * and hands one only to a subscriber with an active pass:
 *
 *   POST /keys  { release, keys: {index: key}, message, signature, publicKey }
 *       the artist deposits a release's keys. The signer must be the account
 *       that registered the release, signing in Kastle either
 *       `kasette:keys:2:<release>:<sha256 of keys>:<time>` or, right after
 *       publishing, the upload list it already signed (no second window);
 *       older clients sign `kasette:keys:1:` with the built-in wallet.
 *       With several nodes, each gets only a part of each key (Shamir, see
 *       src/lib/crypto/shamir.ts), signed at once with
 *       `kasette:keys:3:<release>:<sha256 of each node's keys, comma-separated>:<time>`.
 *   POST /key   { release, index, message, signature, publicKey }
 *       a listener asks for one key. The signer must be the built-in wallet
 *       of an account that paid a subscription in the last 31 days.
 *   POST /upload  (body: the file, streamed; headers X-Kasette-Message,
 *       X-Kasette-Signature, X-Kasette-PublicKey, X-Kasette-Kind, X-Kasette-Pieces)
 *       an artist's encrypted track goes to Sia through renterd. Only
 *       Kasette-encrypted files ("KSTE") are taken; the answer is their
 *       public link (the bucket is public: without the key, it is noise).
 *       Message, signed once per publication by the artist's own wallet
 *       (Kastle): `kasette:upload:2:<id of each file, comma-separated>:<time>`,
 *       a file's id being the sha256 of its 64 MB pieces' sha256 (comma-joined),
 *       valid 2 hours for every file of the list.
 *
 *   WS /town
 *       Kasette City: the square where listeners' K7s meet and their rooms
 *       (town.mjs). The first message proves the account
 *       (`kasette:town:1:<time>`); K7s, rooms, friendships, each room's
 *       guestbook, the gift inboxes, the co-hosts and the reports K7s filed
 *       are kept in gateway/data/town.json. Positions, chat, musical
 *       reactions, who listens along, a room's DJ mode and a multiplayer
 *       blind test live in memory only.
 *
 *   POST /relay  { text, message, signature, publicKey }
 *       a subscriber's comment, message or profile, signed instead of paid
 *       (`kasette:relay:1:<sha256 of text>:<time>`, see relay.mjs); read back
 *       with GET /relay?from=<accounts>, quota with GET /relay/usage?account=.
 *
 * A built-in wallet belongs to the account that topped it up with
 * `kasette:session:1:<account>` (read on chain). Signed messages carry a
 * timestamp and are accepted for 5 minutes.
 *
 * Keys are stored encrypted (AES-256-GCM) in gateway/data/keys.json with a
 * secret from KASETTE_GATEWAY_SECRET or generated once in gateway/data/secret.
 * Erasing a release for good means destroying its keys here too (DELETE
 * comes with the next step; today the artist's own copy is destroyed).
 *
 * Run: node gateway/server.mjs   (port 8787, testnet-10 REST API)
 *
 * Sia (optional): RENTERD_URL (default http://127.0.0.1:9980), RENTERD_PASSWORD
 * (renterd's API password: set it in the environment, never in the site),
 * SIA_BUCKET (default kasette) and SIA_PUBLIC_URL, the public S3 address of
 * the bucket's files (default http://127.0.0.1:8080). Without the password,
 * uploads are off and /health says so. SIA_S3_URL: the same files read from
 * inside the server (default: SIA_PUBLIC_URL). KASETTE_DATA: where keys are
 * kept (default gateway/data). NODE_NAME: shown on the « Nœuds » page.
 * The ready-made node package is in node/ (Docker).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { fetchMetadata } from "./metadata.mjs";
import { Readable } from "node:stream";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRenditions } from "./renditions.mjs";
import { batchRoot, rejectReason, usage, withinQuota } from "./relay.mjs";
import { createTown } from "./town.mjs";
import { backupTown, importTownJson, loadTown, openTownDb, townWriter } from "./db.mjs";
import { accountTag, applyCount, emptyDay, pruneUsage } from "./usage.mjs";
import { MIN_STANDARD_SOMPI, PASS_PERIOD_DAA, genuinePass } from "./pass.mjs";
import { acceptSocket } from "./ws.mjs";
import { anchorText, anchorTransaction, grantTransaction, isAnchorBody, largestUtxo, sweepTransaction } from "./anchor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
// A node must say which network and treasury it serves. Falling back to the
// test network silently would run a node nobody notices is wrong; only a
// developer's machine (KASETTE_DEV=1) may rely on the test defaults.
const MISSING = ["KASPA_API", "KASPA_NETWORK", ...(process.env.KASPA_NETWORK === "mainnet" ? ["KASETTE_PAY_ADDRESS"] : [])].filter((k) => !process.env[k]);
if (MISSING.length && process.env.KASETTE_DEV !== "1" && !process.argv.includes("--dev")) {
  console.error(`Réglages manquants : ${MISSING.join(", ")}. Le nœud ne démarre pas (ajoute KASETTE_DEV=1 pour un essai local sur le réseau de test).`);
  process.exit(1);
}
const API = process.env.KASPA_API ?? "https://api-tn10.kaspa.org";
const NETWORK = process.env.KASPA_NETWORK ?? "testnet-10";
const TREASURY = process.env.KASETTE_PAY_ADDRESS ?? "kaspatest:qqf7j0yfz7ps5y7rjwdj5aqqhnfxgdlsttdtrcl9hltszqzzyc4kzfqv6ezzl";
const ORIGINS = (process.env.KASETTE_ORIGINS ?? "http://localhost:3100,http://127.0.0.1:3100").split(",");
const PASS_DAYS = 31;
const FRESH_MS = 5 * 60_000;
const DATA = process.env.KASETTE_DATA ?? join(here, "data");
const RENTERD = (process.env.RENTERD_URL ?? "http://127.0.0.1:9980").replace(/\/$/, "");
const RENTERD_PASSWORD = process.env.RENTERD_PASSWORD ?? "";
const BUCKET = process.env.SIA_BUCKET ?? "kasette";
const SIA_PUBLIC = (process.env.SIA_PUBLIC_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
/** Where this node reads its own Sia files (renterd's S3 on the inside of a server, without going out and back). */
const SIA_S3 = (process.env.SIA_S3_URL ?? SIA_PUBLIC).replace(/\/$/, "");
/**
 * Files on this node's own disk (roadmap, phase 16, simpler nodes): no Sia,
 * no wallet. KASETTE_FILES is the folder; each file is copied to other nodes
 * (POST /mirror) so it outlives one machine. Sia stays possible: with
 * RENTERD_PASSWORD set, files go to Sia as before.
 */
const FILES = process.env.KASETTE_FILES ?? "";
const LOCAL = Boolean(FILES) && !RENTERD_PASSWORD;
const HOSTING = LOCAL || Boolean(RENTERD_PASSWORD);
/** Room kept free on the disk, beyond each file taken. */
const DISK_MARGIN = 2 * 1024 ** 3;
/** Room on the files disk (bytes), shown on /health and the dashboard: when to grow it. */
function diskUsage() {
  if (!LOCAL) return {};
  try {
    const fs = statfsSync(FILES);
    return { disk: { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize } };
  } catch {
    return {};
  }
}
/** Public address of the stored files, as written in the releases' links. */
const PUBLIC_FILES = LOCAL ? `${(process.env.NODE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 8787}`).replace(/\/$/, "")}/files` : SIA_PUBLIC;
const localPath = (p) => join(FILES, ...p.split("/"));
/**
 * The wallet this node belongs to (NODE_OPERATOR), shown on /health and
 * /stats: the site only takes an announcement, and the treasury only pays,
 * when the wallet that announced the node is the one the node itself names.
 * Someone announcing another person's server can't change what it says.
 */
const OPERATOR = /^kaspa(test)?:[a-z0-9]{61,63}$/.test(process.env.NODE_OPERATOR ?? "") ? process.env.NODE_OPERATOR : null;
if (LOCAL) mkdirSync(FILES, { recursive: true });
/** Largest file taken: a long Hi-Res track is a few hundred MB, a podcast video up to 4 GB. */
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;
/** How long one signed list of files stays valid (a big release takes a while to upload). */
const BATCH_MS = 2 * 60 * 60_000;
const UPLOAD = "kasette:upload:2:";

// ---------- Kaspa SDK (signature checks) ----------
const sdkDir = join(here, "..", "public", "vendor", "kaspa");
const kaspa = await import(pathToFileURL(join(sdkDir, "kaspa.js")).href);
await kaspa.default({ module_or_path: readFileSync(join(sdkDir, "kaspa_bg.wasm")) });

/** The address that signed `message`, or null if the signature is wrong. */
function signer(message, signature, publicKey) {
  try {
    if (!kaspa.verifyMessage({ message, signature, publicKey })) return null;
    return new kaspa.PublicKey(publicKey).toAddress(NETWORK).toString();
  } catch {
    return null;
  }
}

// ---------- key store, encrypted at rest ----------
mkdirSync(DATA, { recursive: true });
const secretFile = join(DATA, "secret");
const SECRET = process.env.KASETTE_GATEWAY_SECRET
  ? Buffer.from(process.env.KASETTE_GATEWAY_SECRET, "base64")
  : existsSync(secretFile)
    ? readFileSync(secretFile)
    : (() => {
        const s = randomBytes(32);
        writeFileSync(secretFile, s, { mode: 0o600 });
        return s;
      })();
const storeFile = join(DATA, "keys.json");

function loadStore() {
  if (!existsSync(storeFile)) return {};
  const { iv, tag, data } = JSON.parse(readFileSync(storeFile, "utf8"));
  const d = createDecipheriv("aes-256-gcm", SECRET, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8"));
}
function saveStore(store) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", SECRET, iv);
  const data = Buffer.concat([c.update(JSON.stringify(store), "utf8"), c.final()]);
  writeFileSync(storeFile, JSON.stringify({ iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") }));
}
let store = loadStore();

// ---------- chain reads (testnet REST API) ----------
const text = (hex) => {
  try {
    return hex ? Buffer.from(hex, "hex").toString("utf8") : "";
  } catch {
    return "";
  }
};
/** An address's transactions, kept a minute: the same checks repeat (keys, receipts, uploads). */
const historyCache = new Map();
async function history(address) {
  const hit = historyCache.get(address);
  if (hit && Date.now() - hit.at < 60_000) return hit.list;
  const r = await fetch(`${API}/addresses/${encodeURIComponent(address)}/full-transactions?limit=500&resolve_previous_outpoints=light`);
  if (!r.ok) throw new Error(`API ${r.status}`);
  const list = await r.json();
  if (historyCache.size > 5000) historyCache.clear();
  historyCache.set(address, { at: Date.now(), list });
  return list;
}
const sender = (tx) => tx.inputs?.[0]?.previous_outpoint_address;

/** The account a built-in wallet belongs to (its top-up names it), or null. */
async function ownerOf(sessionAddress) {
  for (const tx of await history(sessionAddress)) {
    const from = sender(tx);
    if (from && from !== sessionAddress && text(tx.payload) === `kasette:session:1:${from}`) return from;
  }
  return null;
}

/** Who registered `release:<txId>`. */
async function releaseOwner(release) {
  const txId = release.slice("release:".length);
  const r = await fetch(`${API}/transactions/${txId}?resolve_previous_outpoints=light`);
  if (!r.ok) return null;
  const tx = await r.json();
  return text(tx.payload).startsWith("kasette:release:1:") ? sender(tx) : null;
}

/** The registration transaction and the payload its artist wrote. */
async function releaseTx(release) {
  const txId = release.slice("release:".length);
  const r = await fetch(`${API}/transactions/${txId}?resolve_previous_outpoints=light`);
  if (!r.ok) return null;
  const tx = await r.json();
  const payload = text(tx.payload);
  if (!payload.startsWith("kasette:release:1:")) return null;
  try {
    return { owner: sender(tx), data: JSON.parse(payload.slice("kasette:release:1:".length)) };
  } catch {
    return null;
  }
}

/**
 * The object keys of the files one release points at. Only the release's own
 * links count, so an artist can never ask a node to delete someone else's file.
 */
function releaseObjectKeys(data) {
  return releaseFiles(data).map((f) => f.key);
}

/** The files a release points at, with the URL it declares for each. */
function releaseFiles(data) {
  const files = new Map();
  for (const track of data.tr ?? []) {
    if (!Array.isArray(track)) continue;
    for (const value of track) {
      if (typeof value !== "string" || !/^https?:\/\//.test(value)) continue;
      try {
        const url = new URL(value);
        const m = /^\/files\/([^/]+)\/(.+)$/.exec(url.pathname);
        if (m && m[1] === BUCKET && m[2]) files.set(decodeURIComponent(m[2]), url.href);
      } catch {
        // Not one of our file links: ignored.
      }
    }
  }
  return [...files].map(([key, url]) => ({ key, url }));
}

/** Virtual DAA score of the network (pass expiries are written in it), cached a minute. */
let daaCache = { at: 0, value: 0 };
async function virtualDaa() {
  if (Date.now() - daaCache.at < 60_000 && daaCache.value) return daaCache.value;
  const r = await fetch(`${API}/info/blockdag`);
  if (!r.ok) throw new Error(`API ${r.status}`);
  daaCache = { at: Date.now(), value: Number((await r.json()).virtualDaaScore) };
  return daaCache.value;
}

/**
 * Tier of the account's live subscription, or null: the same rule as the site
 * (lib/kaspa/testnet/pass.ts). A pass (`kasette:2:<MINT|RENEW>:<TIER>:<expires DAA>`)
 * counts while it has not expired, its covenant output (index 1) is unspent
 * (a renewal or a closing spends it) and the payment was not refunded on
 * request (`kasette:refund:1:<payment txId>`). First-version payments
 * (`kasette:1:`) keep the old rule: Standard for PASS_DAYS days.
 */
async function passTier(account) {
  const txs = await history(account);
  const spent = new Set();
  const refunded = new Set();
  for (const tx of txs) {
    for (const i of tx.inputs ?? []) if (i.previous_outpoint_hash) spent.add(`${i.previous_outpoint_hash}:${i.previous_outpoint_index ?? 0}`);
    const t = text(tx.payload ?? "");
    if (tx.is_accepted && sender(tx) === account && t.startsWith("kasette:refund:1:")) refunded.add(t.slice("kasette:refund:1:".length).trim());
  }
  const paidHere = (tx) => tx.is_accepted && sender(tx) === account && (tx.outputs ?? []).some((o) => o.script_public_key_address === TREASURY);
  const passes = txs
    .filter((tx) => paidHere(tx) && text(tx.payload ?? "").startsWith("kasette:2:"))
    .sort((a, b) => (b.block_time ?? 0) - (a.block_time ?? 0));
  if (passes.length) {
    const daa = await virtualDaa();
    for (const tx of passes) {
      const [, , action, tier, expires] = text(tx.payload).split(":");
      if ((action !== "MINT" && action !== "RENEW") || !/^\d+$/.test(expires ?? "")) continue;
      if (refunded.has(tx.transaction_id) || spent.has(`${tx.transaction_id}:1`) || Number(expires) <= daa) continue;
      // A mint can't run past one period from now (same rule as the site).
      if (action === "MINT" && Number(expires) > daa + PASS_PERIOD_DAA) continue;
      // The covenant script and the price paid, not the payload, decide.
      if (!genuinePass(tx, { owner: account, treasuryAddress: TREASURY, tier, expires })) continue;
      return tier;
    }
  }
  const since = Date.now() - PASS_DAYS * 86_400_000;
  // At least the lowest Standard price ever charged, not just any amount.
  const paidEnough = (tx) => (tx.outputs ?? []).some((o) => o.script_public_key_address === TREASURY && Number(o.amount) >= MIN_STANDARD_SOMPI);
  const legacy = txs.some((tx) => paidHere(tx) && paidEnough(tx) && (tx.block_time ?? 0) >= since && text(tx.payload ?? "").startsWith("kasette:1:") && !refunded.has(tx.transaction_id));
  return legacy ? "STANDARD" : null;
}
const subscribed = async (account) => (await passTier(account)) !== null;

/**
 * Free access (on by default; KASETTE_FREE_ACCESS=0 restores the paid rules):
 * every account gets the keys, and its comments and messages are relayed
 * within the FREE quota of relay.mjs (a subscriber keeps their own tier's).
 */
const FREE_ACCESS = process.env.KASETTE_FREE_ACCESS !== "0";
const relayTier = async (account) => (await passTier(account)) ?? (FREE_ACCESS ? "FREE" : null);

// ---------- HTTP ----------
function send(res, origin, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    // "*": public answers (node state, video qualities) any copy of the site may read.
    ...((origin === "*" || ORIGINS.includes(origin)) && { "Access-Control-Allow-Origin": origin, Vary: "Origin" }),
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range, Authorization, X-Kasette-Message, X-Kasette-Signature, X-Kasette-PublicKey, X-Kasette-Pieces, X-Kasette-Kind, X-Kasette-Size",
  });
  res.end(JSON.stringify(body));
}
const fail = (status, error) => Object.assign(new Error(error), { status });

/** Checks a signed request; returns the account behind the built-in wallet. */
async function authenticate({ message, signature, publicKey }, prefix) {
  if (typeof message !== "string" || !message.startsWith(prefix)) throw fail(400, "Message invalide.");
  const at = Number(message.split(":").at(-1));
  if (!(Math.abs(Date.now() - at) < FRESH_MS)) throw fail(401, "Demande expirée : réessaie.");
  const address = signer(message, signature, publicKey);
  if (!address) throw fail(401, "Signature invalide.");
  // A built-in wallet speaks for the account that topped it up; otherwise the
  // signer is the account itself (the Kasette wallet signs directly).
  const account = (await ownerOf(address)) ?? address;
  seenAccount(account);
  return account;
}

// ---------- relayed actions ("tout compris", see relay.mjs) ----------
/**
 * A subscriber's comments, messages and profile go through the nodes instead
 * of each being a transaction they pay: the wallet signs, the node checks the
 * subscription and the quota and keeps the signed action. The site sends each
 * action to every node and reads them back from all, so one node down loses
 * nothing. Kept in gateway/data/relay.jsonl (one signed action per line).
 *
 * Every ANCHOR_MS, the ids taken since the last batch are summed up in one
 * root and written on chain from the node's own small wallet (anchor.mjs):
 * the actions are already signed by their authors, the anchor dates them.
 * Only written batches are kept (relay-anchors.jsonl, GET /relay/anchors,
 * each with its txId); while the wallet is empty, the ids wait for the next
 * batch. The wallet's address is on /health (anchorAddress): fund it with a
 * few KAS, it pays about 0.0018 KAS per batch.
 */
const relayFile = join(DATA, "relay.jsonl");
const anchorFile = join(DATA, "relay-anchors.jsonl");
const readLines = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        })
    : [];
const relayed = readLines(relayFile);
const relayIds = new Set(relayed.map((r) => r.id));
const anchors = readLines(anchorFile);
// Batches from before on-chain writing (no txId) are written again.
const lastWritten = anchors.filter((a) => a.txId).at(-1)?.at ?? 0;
let unanchored = relayed.filter((r) => r.at > lastWritten).map((r) => r.id);
const ANCHOR_MS = Number(process.env.KASETTE_ANCHOR_MINUTES ?? 10) * 60_000;

async function relay(b) {
  const now = Date.now();
  const textIn = typeof b.text === "string" ? b.text : "";
  const message = String(b.message ?? "");
  const why = rejectReason(textIn, message, now);
  if (why) throw fail(400, why);
  const address = signer(message, b.signature, b.publicKey);
  if (!address) throw fail(401, "Signature invalide.");
  const from = (await ownerOf(address).catch(() => null)) ?? address;
  const tier = await relayTier(from).catch(() => (FREE_ACCESS ? "FREE" : null));
  if (!tier) throw fail(402, "Abonnement requis : sans abonnement, l'action passe par la chaîne.");
  const id = createHash("sha256").update(message).digest("hex");
  if (relayIds.has(id)) return { id, ...usage(relayed, from, tier, now) };
  if (!withinQuota(relayed, from, tier, textIn, now)) throw fail(429, "Quota du mois atteint : l'action passe par la chaîne.");
  const record = { id, from, at: Number(message.split(":").at(-1)), text: textIn, message, signature: String(b.signature), publicKey: String(b.publicKey) };
  relayed.push(record);
  relayIds.add(id);
  unanchored.push(id);
  writeFileSync(relayFile, JSON.stringify(record) + "\n", { flag: "a" });
  return { id, ...usage(relayed, from, tier, now) };
}

/** Actions written by `from` (comma-separated accounts), newest last. */
function relayedBy(params) {
  const from = new Set(String(params.get("from") ?? "").split(",").filter(Boolean).slice(0, 500));
  const since = Number(params.get("since") ?? 0) || 0;
  return relayed.filter((r) => from.has(r.from) && r.at >= since).slice(-5000);
}

// The node's own wallet, made on first start; its key never leaves DATA.
const anchorKeyFile = join(DATA, "anchor.key");
if (!existsSync(anchorKeyFile)) writeFileSync(anchorKeyFile, randomBytes(32).toString("hex"), { mode: 0o600 });
const anchorKey = new kaspa.PrivateKey(readFileSync(anchorKeyFile, "utf8").trim());
const ANCHOR_ADDRESS = anchorKey.toAddress(NETWORK).toString();
let anchorState = "en attente";
/** Why the last write failed, shown on /health to fix it from outside. */
let anchorError = null;
/** The last refused transaction and the output it spent (public data), to diagnose from outside. */
let anchorTried = null;

// Publication grants: the first artists publish for free (POST /grant). The
// node pays, to the artist's own wallet, the 0.2 KAS their registration will
// then send to the treasury, plus the fee. The artist still signs the
// registration: that signature is what makes the release theirs.
const grantKeyFile = join(DATA, "grant.key");
if (!existsSync(grantKeyFile)) writeFileSync(grantKeyFile, randomBytes(32).toString("hex"), { mode: 0o600 });
const grantKey = new kaspa.PrivateKey(readFileSync(grantKeyFile, "utf8").trim());
const GRANT_ADDRESS = grantKey.toAddress(NETWORK).toString();
const GRANT_SOMPI = BigInt(process.env.GRANT_SOMPI ?? 200_000_000);
const GRANT_LIMIT = Number(process.env.GRANT_LIMIT ?? 100);
const grantFile = join(DATA, "grants.jsonl");
const grants = readLines(grantFile);

/**
 * Sends a signed anchor, checking the API answers with its id: some API
 * servers drop the payload (seen from Australia, Nov. 2026), which breaks the
 * signature. Then a peer node submits it from elsewhere (POST /anchor/forward).
 */
async function submitAnchor(built) {
  const post = async (url) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) });
    const answer = await r.json().catch(() => ({}));
    if (r.ok && answer.transactionId === built.id) return built.id;
    throw new Error(answer.transactionId && answer.transactionId !== built.id ? `l'API a modifié la transaction (${answer.transactionId})` : (answer.error ?? JSON.stringify(answer.detail ?? `HTTP ${r.status}`)));
  };
  try {
    return await post(`${API}/transactions`);
  } catch (direct) {
    for (const peer of await peerList().catch(() => [])) {
      try {
        return await post(`${peer}/anchor/forward`);
      } catch {}
    }
    throw direct;
  }
}

/**
 * Credits an artist's wallet once, so their first registration (0.2 KAS to the
 * treasury, plus the fee) can be signed without them buying anything.
 * Refused when that address was already funded, or when the launch places are
 * gone; fails when the grant wallet is empty (shown on /health).
 */
/**
 * Every address already funded, here and on the peers we can reach: a credit
 * is offered once per artist, whichever node pays it. A peer that does not
 * answer is ignored (the local list still refuses a second local credit).
 */
async function grantedEverywhere() {
  const set = new Set(grants.map((g) => g.to));
  const peers = await peerList().catch(() => []);
  await Promise.all(
    peers.slice(0, 8).map(async (url) => {
      const r = await fetch(`${url}/grants`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (!r?.ok) return;
      const j = await r.json().catch(() => null);
      for (const a of j?.grants ?? []) if (typeof a === "string") set.add(a);
    }),
  );
  return set;
}

// Grants are paid one at a time: two requests for the same address cannot
// both pass the "already funded" check before the first one is recorded.
let grantQueue = Promise.resolve();
// One credit per visitor address per day, so fresh wallets from one machine
// cannot empty the grant wallet.
const GRANT_IP_MS = 24 * 3600_000;
const grantIps = new Map();
function grantSerial(address, ip) {
  const run = grantQueue.then(() => grantTo(address, ip));
  grantQueue = run.catch(() => {});
  return run;
}

async function grantTo(address, ip = "") {
  const now = Date.now();
  for (const [k, at] of grantIps) if (now - at > GRANT_IP_MS) grantIps.delete(k);
  if (ip && grantIps.has(ip)) throw fail(429, "Un crédit a déjà été accordé depuis cette connexion aujourd'hui.");
  let to;
  try {
    to = new kaspa.Address(String(address ?? "")).toString();
  } catch {
    throw fail(400, "Adresse invalide.");
  }
  if (grants.some((g) => g.to === to)) throw fail(409, "Ce compte a déjà reçu son crédit de publication.");
  if (grants.length >= GRANT_LIMIT) throw fail(410, "Les places de lancement sont épuisées.");
  // One credit per artist across the network, not per node.
  const everywhere = await grantedEverywhere();
  if (everywhere.has(to)) throw fail(409, "Ce compte a déjà reçu son crédit de publication sur un autre nœud Kasette.");
  // The 50 places count for the whole network, not for each node.
  if (everywhere.size >= GRANT_LIMIT) throw fail(410, "Les places de lancement sont épuisées.");
  // The dedicated grant wallet first; else the node's own wallet (the one the
  // operator already funded for anchors), keeping a reserve for anchoring.
  const needed = Number(GRANT_SOMPI) / 1e8;
  const balanceKas = async (a) => {
    const r = await fetch(`${API}/addresses/${a}/balance`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    return r ? Number(r.balance) / 1e8 : 0;
  };
  const [grantBalance, anchorBalance] = await Promise.all([balanceKas(GRANT_ADDRESS), balanceKas(ANCHOR_ADDRESS)]);
  const payer =
    grantBalance >= needed
      ? { key: grantKey, address: GRANT_ADDRESS }
      : anchorBalance >= needed + 0.5
        ? { key: anchorKey, address: ANCHOR_ADDRESS }
        : null;
  if (!payer) throw fail(503, "Le portefeuille de financement est vide.");
  const utxos = await fetch(`${API}/addresses/${payer.address}/utxos`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const built = grantTransaction(kaspa, { key: payer.key, network: NETWORK, utxo: largestUtxo(utxos), to, sompi: GRANT_SOMPI });
  if (!built) throw fail(503, "Le portefeuille de financement est vide.");
  const r = await fetch(`${API}/transactions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) });
  const answer = await r.json().catch(() => ({}));
  if (!r.ok || answer.transactionId !== built.id) throw fail(502, String(answer.error ?? "Transaction refusée.").slice(0, 300));
  const record = { to, at: Date.now(), txId: built.id, sompi: String(GRANT_SOMPI), from: payer.address };
  grants.push(record);
  appendFileSync(grantFile, JSON.stringify(record) + "\n");
  if (ip) grantIps.set(ip, Date.now());
  return { txId: built.id, sompi: String(GRANT_SOMPI) };
}

/**
 * Empties a node wallet into the treasury (the operator's own money, sent back
 * to the operator's own account). The key never leaves the volume and the
 * treasury is the only recipient, so a call cannot divert anything — it can
 * only stop the credits (grant wallet) or the anchors (anchor wallet) until
 * the operator funds them again.
 */
// Only the operator may call /rescue, with "Authorization: Bearer <token>".
// The node only knows the token's SHA-256 (a 64-character random token: its
// hash can be public). KASETTE_RESCUE_SHA256 overrides it; "off" disables.
const RESCUE_SHA256 = process.env.KASETTE_RESCUE_SHA256 ?? "9d8ddea02104edd460c056bb62ed52d2530fc30bab53d75ee32cead5783f83d0";
function rescueAllowed(req) {
  if (!/^[0-9a-f]{64}$/.test(RESCUE_SHA256)) return false;
  const token = String(req?.headers?.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (token.length < 32) return false;
  return timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(RESCUE_SHA256, "hex"));
}

async function rescueToTreasury(which) {
  const wallet = which === "anchor" ? "anchor" : "grant";
  const [key, address] = wallet === "anchor" ? [anchorKey, ANCHOR_ADDRESS] : [grantKey, GRANT_ADDRESS];
  if (!TREASURY || !/^kaspa(test)?:[a-z0-9]{61,63}$/.test(TREASURY)) throw fail(503, "Adresse de trésorerie non configurée.");
  const utxos = await fetch(`${API}/addresses/${address}/utxos`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const built = sweepTransaction(kaspa, { key, network: NETWORK, utxo: largestUtxo(utxos), to: TREASURY });
  if (!built) throw fail(409, "Ce portefeuille n'a rien à envoyer.");
  if (built.sent < 100_000_000n) throw fail(409, "Le portefeuille contient moins de 1 KAS : rien à récupérer.");
  const r = await fetch(`${API}/transactions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) });
  const answer = await r.json().catch(() => ({}));
  if (!r.ok || answer.transactionId !== built.id) throw fail(502, String(answer.error ?? "Transaction refusée.").slice(0, 300));
  return { wallet, from: address, to: TREASURY, txId: built.id, sent: String(built.sent), fee: String(built.fee) };
}

async function anchorBatch() {  if (!unanchored.length) return;
  const ids = [...unanchored];
  const entry = { at: Date.now(), root: batchRoot(ids), count: ids.length };
  try {
    const utxos = await fetch(`${API}/addresses/${ANCHOR_ADDRESS}/utxos`).then((r) => (r.ok ? r.json() : []));
    const utxo = largestUtxo(utxos);
    const built = utxo && anchorTransaction(kaspa, { key: anchorKey, network: NETWORK, utxo, text: anchorText(entry) });
    if (!built) {
      anchorState = "wallet vide";
      return;
    }
    anchorTried = { utxo, transaction: built.body.transaction, sdk: kaspa.version?.() ?? null, node: process.version, arch: process.arch };
    const txId = await submitAnchor(built);
    const written = { ...entry, txId, fee: Number(built.fee) };
    anchors.push(written);
    writeFileSync(anchorFile, JSON.stringify(written) + "\n", { flag: "a" });
    const done = new Set(ids);
    unanchored = unanchored.filter((id) => !done.has(id));
    anchorState = "ok";
    anchorError = null;
    anchorTried = null;
  } catch (e) {
    anchorState = "erreur";
    anchorError = String(e.message ?? e).slice(0, 300);
    console.error("Ancrage :", e.message);
  }
}
setInterval(() => void anchorBatch(), ANCHOR_MS).unref();

// ---------- account vault: an account sealed by its owner's passkey ----------
// A listener can back up their Kasette account sealed by a passkey that Google
// or Apple syncs; the node only keeps that sealed copy, which it cannot open,
// under an id derived from the passkey. Anyone may read it (useless without
// the passkey); only the account that wrote it may replace it.
const vaultFile = join(DATA, "vault.json");
const vaultDeletedFile = join(DATA, "vault-deleted.jsonl");
// Editorial pitches: signed by the artist, two per week and per account.
const pitchFile = join(DATA, "pitch.jsonl");
const pitchStatusFile = join(DATA, "pitch-status.json");
const pitchEntries = existsSync(pitchFile) ? readLines(pitchFile) : [];
const committeeFile = join(DATA, "committee.json");
const pitchVotesFile = join(DATA, "pitch-votes.jsonl");
const committee = existsSync(committeeFile) ? JSON.parse(readFileSync(committeeFile, "utf8")) : { members: [] };
const pitchVotes = existsSync(pitchVotesFile) ? readLines(pitchVotesFile) : [];
const isCommittee = (account) => committee.members.includes(account);
const pitchStatuses = existsSync(pitchStatusFile) ? JSON.parse(readFileSync(pitchStatusFile, "utf8")) : {};
for (const p of pitchEntries) if (!p.id) p.id = randomBytes(8).toString("hex");
const VAULT_ID = /^[0-9a-f]{64}$/;
const VAULT_MAX = 8_000;
// Caps: a signed write is cheap, so without them anyone could fill the disk or
// make every write rewrite a huge file. Overridable for tests.
const VAULT_MAX_ENTRIES = Number(process.env.KASETTE_VAULT_MAX_ENTRIES ?? 10_000);
const VAULT_MAX_BYTES = Number(process.env.KASETTE_VAULT_MAX_BYTES ?? 64 * 1024 * 1024);
const VAULT_MAX_PER_OWNER = Number(process.env.KASETTE_VAULT_MAX_PER_OWNER ?? 3);
const VAULT_WRITES_PER_HOUR = Number(process.env.KASETTE_VAULT_WRITES_PER_HOUR ?? 30);
const vault = {};
let vaultBytes = 0;
try {
  if (existsSync(vaultFile)) {
    const saved = JSON.parse(readFileSync(vaultFile, "utf8"));
    for (const [id, entry] of Object.entries(saved)) {
      if (VAULT_ID.test(id) && entry && typeof entry.owner === "string" && typeof entry.blob === "string") {
        vault[id] = entry;
        vaultBytes += entry.blob.length;
      }
    }
  }
} catch (e) {
  // Never start on an empty vault silently: keep the unreadable file aside.
  console.error("vault.json illisible, mis de côté :", e.message);
  try {
    renameSync(vaultFile, `${vaultFile}.corrupt-${Date.now()}`);
  } catch {
    /* nothing more to do */
  }
}
/** Writes vault.json atomically: a crash mid-write must not lose every backup. */
function saveVault() {
  const tmp = `${vaultFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(vault));
  renameSync(tmp, vaultFile);
}
function ownerVaultCount(owner) {
  let count = 0;
  for (const entry of Object.values(vault)) if (entry.owner === owner) count++;
  return count;
}
const vaultWriteHours = new Map();
/** Per-account ceiling, independent of the per-visitor rate limit. */
function vaultWriteAllowed(account) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const seen = vaultWriteHours.get(account);
  if (!seen || seen.hour !== hour) {
    if (vaultWriteHours.size > 100_000) vaultWriteHours.clear();
    vaultWriteHours.set(account, { hour, count: 1 });
    return true;
  }
  return ++seen.count <= VAULT_WRITES_PER_HOUR;
}
/** Minimal trace of a deletion (no blob, no address), for the retention policy. */
function logVaultDeletion(id) {
  try {
    const digest = createHash("sha256").update(id).digest("hex").slice(0, 32);
    appendFileSync(vaultDeletedFile, JSON.stringify({ at: Date.now(), id: digest }) + "\n");
  } catch (e) {
    console.error("journal vault :", e.message);
  }
}

// ---------- listening room: who is listening right now ----------
// A listener whose K7 is in the room (their choice, on their public profile)
// tells the node every minute "I am listening to <genre>", signed by their
// account. Kept in memory only, for 3 minutes: no history, no track title.
// Exchange rates for showing prices in the listener s currency (ECB data via
// frankfurter.dev). Fetched here, not by browsers, so listeners IPs stay private.
let fx = { at: 0, rates: null };
async function rates() {
  if (Date.now() - fx.at < 6 * 3600_000 && fx.rates) return fx;
  try {
    const r = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,CHF,CAD,BRL", { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (j?.rates?.EUR) fx = { at: Date.now(), date: j.date, rates: { USD: 1, ...j.rates } };
  } catch {
    /* keep the last rates */
  }
  return fx;
}
// The Kaspa price in dollars (api.kaspa.org, the network's public service), every 10 minutes.
let kasPrice = { at: 0, usd: null };
async function kasUsd() {
  if (Date.now() - kasPrice.at < 10 * 60_000 && kasPrice.usd) return kasPrice.usd;
  try {
    const r = await fetch("https://api.kaspa.org/info/price?stringOnly=false", { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (Number(j?.price) > 0) kasPrice = { at: Date.now(), usd: Number(j.price) };
  } catch {
    /* keep the last price */
  }
  return kasPrice.usd;
}

const presence = new Map();
const PRESENCE_MS = 3 * 60_000;
const PRESENCE_GENRES = ["hiphop", "electro", "jazz", "ambient", "rock", "none"];
const presentNow = () => {
  const now = Date.now();
  const out = [];
  for (const [account, p] of presence) {
    if (now - p.at > PRESENCE_MS) presence.delete(account);
    else out.push({ account, genre: p.genre, at: p.at });
  }
  return out;
};

// ---------- Kasette City (town.mjs): the square and the rooms, over a WebSocket ----------
// The world lives in SQLite (db.mjs): one row per K7, room, friendship, guestbook,
// gift, co-host list and report. An old town.json is imported once, then renamed,
// so going back to the previous version still finds its file.
const townDb = openTownDb(join(DATA, "town.db"));
let townState = loadTown(townDb);
const legacyTown = join(DATA, "town.json");
if (existsSync(legacyTown)) {
  try {
    const rows = Object.keys(townState.pets).length ? 0 : importTownJson(townDb, JSON.parse(readFileSync(legacyTown, "utf8")));
    if (rows) {
      townState = loadTown(townDb);
      renameSync(legacyTown, `${legacyTown}.imported`);
      console.log(`[town] town.json importé : ${rows} lignes.`);
    }
  } catch (e) {
    console.error(`[town] import de town.json impossible : ${e.message}`);
  }
}
const town = createTown({ state: townState, persist: townWriter(townDb, townState) });
// One consistent copy a day (VACUUM INTO): copying the file while the node writes
// can catch a torn page. backupTown keeps the last seven.
const townBackup = setInterval(() => {
  try {
    backupTown(townDb, join(DATA, "backup"));
  } catch (e) {
    console.error(`[town] sauvegarde : ${e.message}`);
  }
}, 24 * 60 * 60 * 1000);
townBackup.unref();
/** Sockets waiting for their hello, per visitor: a few at most. */
const townPending = new Map();
function townSocket(req, socket, head) {
  const ip = visitor(req);
  if (overLimit(req, "other") || (townPending.get(ip) ?? 0) >= 8) return void socket.destroy();
  const conn = acceptSocket(req, socket, head);
  if (!conn) return;
  townPending.set(ip, (townPending.get(ip) ?? 0) + 1);
  let waiting = true;
  const done = () => {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    const n = (townPending.get(ip) ?? 1) - 1;
    if (n > 0) townPending.set(ip, n);
    else townPending.delete(ip);
  };
  // The first message proves the account; nothing else is read before it.
  const timer = setTimeout(() => conn.close(1008), 15_000);
  let session = null;
  let proving = false;
  conn.onclose = () => {
    done();
    session?.closed();
  };
  conn.onmessage = async (text) => {
    if (session) return session.message(text);
    if (proving) return;
    proving = true;
    try {
      const hello = JSON.parse(text);
      if (hello?.t !== "hello") throw fail(400, "Message invalide.");
      const account = await authenticate(hello, "kasette:town:1:");
      done();
      session = town.open(account, (t) => conn.send(t), () => conn.close(1000));
    } catch (e) {
      conn.send(JSON.stringify({ t: "out", code: e.status === 401 || e.status === 400 ? "auth" : "node" }));
      conn.close(1008);
    }
  };
}

const routes = {
  // Anonymous usage counts (usage.mjs): totals only, nothing that names a visitor.
  "POST /count": async (b) => {
    const why = applyCount(usageDay(), b);
    if (why) throw fail(400, why);
    return { ok: true };
  },
  "POST /vault": async (b) => {
    const id = String(b.id ?? "");
    const blob = String(b.blob ?? "");
    if (!VAULT_ID.test(id) || !blob || blob.length > VAULT_MAX) throw fail(400, "Sauvegarde invalide.");
    const digest = createHash("sha256").update(blob).digest("hex");
    const account = await authenticate(b, `kasette:vault:1:${id}:${digest}:`);
    if (!vaultWriteAllowed(account)) throw fail(429, "Trop de sauvegardes : réessaie plus tard.");
    const previous = vault[id];
    if (previous && previous.owner !== account) throw fail(403, "Cette sauvegarde appartient à un autre compte.");
    if (!previous) {
      if (Object.keys(vault).length >= VAULT_MAX_ENTRIES || vaultBytes + blob.length > VAULT_MAX_BYTES) {
        throw fail(503, "Le service de sauvegarde est plein : réessaie plus tard.");
      }
      if (ownerVaultCount(account) >= VAULT_MAX_PER_OWNER) {
        throw fail(429, "Limite de sauvegardes atteinte pour ce compte.");
      }
    }
    const previousBytes = previous ? previous.blob.length : 0;
    vault[id] = { owner: account, blob, at: Date.now() };
    vaultBytes += blob.length - previousBytes;
    try {
      saveVault();
    } catch (e) {
      // Roll back memory if the disk refused the write.
      if (previous) vault[id] = previous;
      else delete vault[id];
      vaultBytes -= blob.length - previousBytes;
      console.error("vault : écriture impossible :", e.message);
      throw fail(500, "Sauvegarde impossible pour l'instant : réessaie.");
    }
    return { ok: true };
  },
  // The owner deletes their own sealed copy (same signature scheme as POST,
  // a different prefix so a stored POST proof cannot be replayed as a delete).
  "DELETE /vault": async (b) => {
    const id = String(b.id ?? "");
    if (!VAULT_ID.test(id)) throw fail(400, "Sauvegarde invalide.");
    const account = await authenticate(b, `kasette:vault:delete:1:${id}:`);
    if (!vaultWriteAllowed(account)) throw fail(429, "Trop de sauvegardes : réessaie plus tard.");
    const entry = vault[id];
    if (!entry) return { ok: true };
    if (entry.owner !== account) throw fail(403, "Cette sauvegarde appartient à un autre compte.");
    delete vault[id];
    vaultBytes -= entry.blob.length;
    try {
      saveVault();
    } catch (e) {
      vault[id] = entry;
      vaultBytes += entry.blob.length;
      console.error("vault : suppression impossible :", e.message);
      throw fail(500, "Suppression impossible pour l'instant : réessaie.");
    }
    logVaultDeletion(id);
    return { ok: true };
  },
  // An artist asks for an editorial slot (the Friday cassette, playlists).
  // Kept as signed lines in gateway/data/pitch.jsonl for the curator.
  "POST /pitch": async (b) => {
    const releaseId = String(b.releaseId ?? "");
    const text = String(b.text ?? "").trim();
    if (!/^[A-Za-z0-9:_-]{1,160}$/.test(releaseId) || !text || text.length > 300) throw fail(400, "Candidature invalide.");
    const digest = createHash("sha256").update(text).digest("hex");
    const account = await authenticate(b, `kasette:pitch:1:${releaseId}:${digest}:`);
    const week = Math.floor(Date.now() / (7 * 86_400_000));
    if (pitchEntries.filter((p) => p.account === account && p.week === week).length >= 2) {
      throw fail(429, "Deux candidatures par semaine au maximum.");
    }
    const entry = { id: randomBytes(8).toString("hex"), account, releaseId, text, at: Date.now(), week };
    appendFileSync(pitchFile, JSON.stringify(entry) + "\n");
    pitchEntries.push(entry);
    return { ok: true };
  },
  // An artist reads back their own pitches and their status.
  "POST /pitch/mine": async (b) => {
    const account = await authenticate(b, "kasette:pitch-mine:1:");
    return {
      pitches: pitchEntries
        .filter((p) => p.account === account)
        .slice(-20)
        .map((p) => ({ id: p.id, releaseId: p.releaseId, text: p.text, at: p.at, status: pitchStatuses[p.id]?.status ?? "received" })),
    };
  },
  // Committee members: open pitches to examine (no applicant address).
  "POST /pitch/open": async (b) => {
    const account = await authenticate(b, "kasette:pitch-open:1:");
    if (!isCommittee(account)) throw fail(403, "Réservé au comité d'écoute.");
    return {
      pitches: pitchEntries
        .filter((p) => !["selected", "rejected"].includes(pitchStatuses[p.id]?.status ?? "received"))
        .slice(-100)
        .map((p) => ({ id: p.id, releaseId: p.releaseId, text: p.text, at: p.at })),
    };
  },
  // Curator: latest pitches with their status, and status changes.
  "POST /pitch/status": async (b, req) => {
    if (!rescueAllowed(req)) throw fail(403, "Réservé à l'opérateur du nœud.");
    const id = String(b.id ?? "");
    const status = String(b.status ?? "");
    if (!/^[0-9a-f]{8,64}$/.test(id) || !["received", "listening", "selected", "rejected"].includes(status)) {
      throw fail(400, "Statut invalide.");
    }
    if (!pitchEntries.some((p) => p.id === id)) throw fail(404, "Candidature inconnue.");
    pitchStatuses[id] = { status, at: Date.now() };
    writeFileSync(pitchStatusFile, JSON.stringify(pitchStatuses));
    return { ok: true };
  },
  "POST /pitch/vote": async (b) => {
    const pitchId = String(b.pitchId ?? "");
    const vote = String(b.vote ?? "");
    const entry = pitchEntries.find((p) => p.id === pitchId);
    if (!entry || !["listening", "selected", "rejected"].includes(vote)) throw fail(400, "Vote invalide.");
    const account = await authenticate(b, `kasette:pitch-vote:1:${pitchId}:${vote}:`);
    if (!isCommittee(account)) throw fail(403, "Réservé au comité d'écoute.");
    if (entry.account === account) throw fail(403, "On ne vote pas pour sa propre sortie.");
    const already = pitchVotes.findIndex((v) => v.pitchId === pitchId && v.account === account);
    const fresh = { pitchId, account, vote, at: Date.now() };
    if (already >= 0) pitchVotes[already] = fresh;
    else pitchVotes.push(fresh);
    writeFileSync(pitchVotesFile, pitchVotes.map((v) => JSON.stringify(v)).join("\n") + "\n");
    return { ok: true };
  },
  "POST /pitch/committee/mine": async (b) => {
    const account = await authenticate(b, "kasette:committee-mine:1:");
    return { member: isCommittee(account) };
  },
  "POST /pitch/committee": async (b, req) => {
    if (!rescueAllowed(req)) throw fail(403, "Réservé à l'opérateur du nœud.");
    const add = Array.isArray(b.add) ? b.add.filter((a) => typeof a === "string") : [];
    const remove = Array.isArray(b.remove) ? b.remove.filter((a) => typeof a === "string") : [];
    committee.members = [...new Set([...committee.members.filter((m) => !remove.includes(m)), ...add])];
    writeFileSync(committeeFile, JSON.stringify(committee));
    return { ok: true, members: committee.members };
  },
  "POST /presence": async (b) => {
    const account = await authenticate(b, "kasette:presence:1:");
    const genre = String(b.message).split(":")[3];
    if (!PRESENCE_GENRES.includes(genre)) throw fail(400, "Genre inconnu.");
    if (presence.size > 20_000) presentNow();
    presence.set(account, { genre, at: Date.now() });
    return { ok: true };
  },
  "POST /relay": async (b) => relay(b),
  // Credits an artist's wallet for their first publications (first 100 artists).
  "POST /grant": async (b, req) => grantSerial(b.address, visitor(req)),
  // Sends a node wallet's leftover KAS back to the treasury. The key never
  // leaves the volume, and the treasury is the only possible recipient: a
  // call can only return the operator's own money, never divert it.
  "POST /rescue": async (b, req) => {
    if (!rescueAllowed(req)) throw fail(403, "Réservé à l'opérateur du nœud.");
    return rescueToTreasury(b?.wallet);
  },
  // Submits another node's signed anchor from here (its own API may alter it).
  "POST /anchor/forward": async (b) => {
    if (!isAnchorBody(b)) throw fail(400, "Seules les preuves Kasette sont relayées.");
    const r = await fetch(`${API}/transactions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ transaction: b.transaction }) });
    const answer = await r.json().catch(() => ({}));
    if (!r.ok || !answer.transactionId) throw fail(502, String(answer.error ?? "Transaction refusée.").slice(0, 300));
    return { transactionId: answer.transactionId };
  },
  "POST /receipt": async (b) => receipt(b),
  "GET /health": async () => ({ ...diskUsage(), ok: true, name: process.env.NODE_NAME ?? "Nœud Kasette", releases: Object.keys(store).length, operator: OPERATOR, anchorAddress: ANCHOR_ADDRESS, anchor: anchorState, grantAddress: GRANT_ADDRESS, grants: grants.length, grantLimit: GRANT_LIMIT, ...(anchorError && { anchorError }), sia: HOSTING, storage: LOCAL ? "disque" : RENTERD_PASSWORD ? "sia" : null, siaPublic: PUBLIC_FILES, town: town.stats() }),

  "POST /keys": async (b) => {
    const release = String(b.release ?? "");
    const keys = b.keys && typeof b.keys === "object" ? b.keys : null;
    if (!/^release:[0-9a-f]{64}$/.test(release) || !keys) throw fail(400, "Demande invalide.");
    const digest = createHash("sha256").update(JSON.stringify(keys)).digest("hex");
    const message = String(b.message ?? "");
    let account;
    if (message.startsWith("kasette:keys:1:")) account = await authenticate(b, `kasette:keys:1:${release}:${digest}:`);
    else {
      // Signed in Kastle by the artist's own account: a keys message, or the upload list.
      // keys:3: the key parts of several nodes signed at once (one window): the
      // list holds each node's sha256, this node's must be in it.
      const parts = message.startsWith(`kasette:keys:3:${release}:`) ? message.slice(`kasette:keys:3:${release}:`.length).split(":")[0].split(",") : [];
      const keysMessage = message.startsWith(`kasette:keys:2:${release}:${digest}:`) || parts.includes(digest);
      if (!keysMessage && !message.startsWith(UPLOAD)) throw fail(400, "Message invalide.");
      const at = Number(message.split(":").at(-1));
      if (!(Math.abs(Date.now() - at) < (keysMessage ? FRESH_MS : BATCH_MS))) throw fail(401, "Demande expirée : réessaie.");
      account = signer(message, b.signature, b.publicKey);
      if (!account) throw fail(401, "Signature invalide.");
      // A built-in wallet speaks for the account that topped it up.
      account = (await ownerOf(account)) ?? account;
    }
    if ((await releaseOwner(release)) !== account) throw fail(403, "Seul le compte qui a publié cette sortie dépose ses clés.");
    store[release] = { ...store[release], ...Object.fromEntries(Object.entries(keys).filter(([i, k]) => /^\d+$/.test(i) && typeof k === "string")) };
    saveStore(store);
    return { ok: true, tracks: Object.keys(store[release]).length };
  },

  /**
   * A mistaken or disputed release, withdrawn as far as a node can go: the
   * keys are destroyed (without them the ciphertext is noise) and the files
   * this node holds for it are deleted. The chain record stays: it cannot be
   * rewritten, and the studio hides the release from the catalogue separately.
   */
  "POST /erase": async (b) => {
    const release = String(b.release ?? "");
    if (!/^release:[0-9a-f]{64}$/.test(release)) throw fail(400, "Demande invalide.");
    const account = await authenticate(b, `kasette:erase:1:${release}:`);
    const found = await releaseTx(release);
    if (!found) throw fail(404, "Sortie introuvable sur la chaîne.");
    if (found.owner !== account) throw fail(403, "Seul le compte qui a publié cette sortie peut la retirer.");
    let files = 0;
    for (const key of releaseObjectKeys(found.data)) {
      try {
        if (LOCAL) {
          await rm(localPath(`${BUCKET}/${key}`), { force: true });
        } else {
          const target = new URL(`${RENTERD}/api/worker/object/${encodeURIComponent(key)}?bucket=${encodeURIComponent(BUCKET)}`);
          await fetch(target, { method: "DELETE", headers: { Authorization: renterdAuth() } });
        }
        files++;
      } catch {
        // A file another node holds, or one already gone: nothing to do here.
      }
    }
    delete store[release];
    saveStore(store);
    return { ok: true, files };
  },

  /**
   * Pulls a release's files from where they live now, so this node can serve
   * them on its own (a second node must not depend on the artist's machine).
   * Signed by the release owner; only the files its own payload declares.
   */
  "POST /fetch": async (b) => {
    const release = String(b.release ?? "");
    if (!/^release:[0-9a-f]{64}$/.test(release)) throw fail(400, "Demande invalide.");
    const account = await authenticate(b, `kasette:fetch:1:${release}:`);
    const found = await releaseTx(release);
    if (!found) throw fail(404, "Sortie introuvable sur la chaîne.");
    if (found.owner !== account) throw fail(403, "Seul le compte qui a publié cette sortie peut la répliquer.");
    // `from`: another node's base URL, when the declared host no longer exists.
    const from = typeof b.from === "string" && /^https?:\/\//.test(b.from) ? b.from.replace(/\/+$/, "") : "";
    let files = 0;
    for (const { key, url } of releaseFiles(found.data)) {
      const target = from ? `${from}${new URL(url).pathname}` : url;
      try {
        const res = await fetch(target);
        if (!res.ok) continue;
        if (LOCAL) {
          const final = localPath(`${BUCKET}/${key}`);
          const part = `${final}.part`;
          mkdirSync(dirname(final), { recursive: true });
          await new Promise((resolve, reject) => {
            const out = createWriteStream(part);
            out.on("finish", () => rename(part, final).then(resolve, reject));
            out.on("error", reject);
            Readable.fromWeb(res.body).pipe(out);
          });
        } else {
          const put = new URL(`${RENTERD}/api/worker/object/${encodeURIComponent(key)}?bucket=${encodeURIComponent(BUCKET)}`);
          const body = Buffer.from(await res.arrayBuffer());
          const r = await fetch(put, { method: "PUT", headers: { Authorization: renterdAuth(), "Content-Length": String(body.length) }, body });
          if (!r.ok) continue;
        }
        files++;
      } catch {
        // A file this node cannot reach: the others are still worth copying.
      }
    }
    return { ok: true, files };
  },

  "POST /key": async (b) => {    const release = String(b.release ?? "");
    const index = Number(b.index);
    if (!/^release:[0-9a-f]{64}$/.test(release) || !Number.isInteger(index)) throw fail(400, "Demande invalide.");
    // A free track (offered by its artist, or every track while access is
    // free) plays without an account: no signature asked. Any other needs one.
    const unsigned = !b.signature;
    const account = unsigned ? null : await authenticate(b, `kasette:key:1:${release}:${index}:`);
    const key = store[release]?.[index];
    if (!key) throw fail(404, "Clé inconnue pour ce morceau.");
    if (unsigned) {
      const found = await releaseTx(release);
      if (found?.data?.f !== 1 && !FREE_ACCESS) throw fail(401, "Compte requis pour écouter ce morceau.");
      return { key };
    }
    // The release's own artist always gets it; a release the artist offers free
    // (`f: 1` on its registration) needs no pass either; others need an active
    // subscription.
    const found = await releaseTx(release);
    if (found?.owner !== account && found?.data?.f !== 1 && !FREE_ACCESS && !(await subscribed(account))) throw fail(402, "Abonnement requis pour écouter ce morceau en entier.");
    return { key };
  },
};

/** Size of the pieces a file is fingerprinted by (lib/gateway/client.ts does the same). */
const PIECE = 64 * 1024 * 1024;
const KINDS = {
  // Music and audio podcast episodes are encrypted ("KSTE"); a video podcast is
  // a plain MP4 ("ftyp" box) for now. Page images (profile photo backgrounds)
  // are plain JPEG, PNG or WebP.
  kste: (b) => b.subarray(0, 4).toString("latin1") === "KSTE",
  mp3: (b) => b.subarray(0, 3).toString("latin1") === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  mp4: (b) => b.subarray(4, 8).toString("latin1") === "ftyp",
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
  // Lyrics: plain UTF-8 text, small, never encrypted (they are meant to be read).
  txt: (b) => b.length > 0 && !b.includes(0),
};
const renterdAuth = () => `Basic ${Buffer.from(`:${RENTERD_PASSWORD}`).toString("base64")}`;
const renditions = createRenditions({ dataDir: DATA, relayBase: `http://127.0.0.1:${PORT}`, siaPublic: PUBLIC_FILES, bucket: BUCKET, renterd: RENTERD, renterdAuth, files: LOCAL ? FILES : null });

/**
 * A file to Sia, streamed: nothing is held in memory, so a 4 GB video goes
 * through a small server. The signed list names each file by the hash of
 * its 64 MB pieces' hashes (X-Kasette-Pieces); every piece is checked as it
 * passes, and the stored object is deleted if one does not match.
 */
/**
 * Checks an upload from its headers alone: size, type, pieces, signature.
 * Also answers POST /upload/check (no body), so a browser learns why a big
 * file would be refused before sending gigabytes for nothing.
 */
/**
 * Full quota on a node: an account with an active subscription, or one that
 * already registered a release. Anyone else gets the small free quota (see
 * useQuota): any Kaspa key costs nothing, so it can't be enough alone.
 */
const PUBLISH_ALLOWLIST = new Set((process.env.PUBLISH_ALLOWLIST ?? "").split(",").map((a) => a.trim()).filter(Boolean));
async function mayPublish(account) {
  // Accounts the operator lets publish anyway (PUBLISH_ALLOWLIST, comma-separated).
  if (PUBLISH_ALLOWLIST.has(account)) return true;
  if (await subscribed(account)) return true;
  return (await history(account)).some((tx) => tx.is_accepted && sender(tx) === account && text(tx.payload).startsWith("kasette:release:1:"));
}
/**
 * Daily quotas on this node. Subscribers and artists with a release:
 * UPLOAD_GB_PER_DAY each (default 20). Everyone else may still publish, with
 * a small free quota: FREE_MB_PER_DAY each (default 500), and FREE_GB_PER_DAY
 * for all of them together (default 5), since Kaspa keys cost nothing to make.
 */
const DAY_QUOTA = Number(process.env.UPLOAD_GB_PER_DAY ?? 20) * 1024 ** 3;
const FREE_QUOTA = Number(process.env.FREE_MB_PER_DAY ?? 500) * 1024 ** 2;
const FREE_POOL = Number(process.env.FREE_GB_PER_DAY ?? 5) * 1024 ** 3;
const quota = { day: "", used: new Map(), free: 0 };
function useQuota(account, size, full, count) {
  const day = new Date().toISOString().slice(0, 10);
  if (quota.day !== day) Object.assign(quota, { day, used: new Map(), free: 0 });
  const used = quota.used.get(account) ?? 0;
  if (used + size > (full ? DAY_QUOTA : FREE_QUOTA)) {
    throw fail(429, full
      ? "Limite d'envoi du jour atteinte sur ce nœud : réessaie demain ou passe par un autre nœud."
      : `Sans abonnement, tu peux envoyer ${Math.round(FREE_QUOTA / 1024 ** 2)} Mo par jour sur ce nœud. Réessaie demain, ou abonne-toi pour envoyer plus.`);
  }
  if (!full && quota.free + size > FREE_POOL) throw fail(429, "Les envois gratuits du jour sont épuisés sur ce nœud : réessaie demain.");
  if (!count) return;
  quota.used.set(account, used + size);
  if (!full) quota.free += size;
}

async function authorizeUpload(req, size, count = true) {
  if (!HOSTING) throw fail(503, "Ce nœud n'héberge pas de fichiers.");
  if (LOCAL && Number.isFinite(size)) {
    const fs = statfsSync(FILES);
    if (fs.bavail * fs.bsize < size + DISK_MARGIN) throw fail(507, "Disque du nœud plein : un autre nœud prendra le fichier.");
  }
  if (!Number.isFinite(size) || size <= 0) throw fail(411, "Taille du fichier manquante.");
  if (size > MAX_UPLOAD) throw fail(413, "Fichier trop gros.");
  const h = (name) => String(req.headers[name] ?? "");
  const kind = h("x-kasette-kind");
  if (!KINDS[kind]) throw fail(415, "Seuls les fichiers chiffrés par Kasette, les épisodes MP3/MP4, les images JPEG, PNG ou WebP et les paroles (texte) sont acceptés.");
  // Lyrics are short by nature: a small cap keeps the nodes free for audio and images.
  if (kind === "txt" && size > 64 * 1024) throw fail(413, "Paroles trop longues (64 Ko maximum).");
  const pieces = h("x-kasette-pieces").split(",");
  if (pieces.length !== Math.ceil(size / PIECE) || pieces.some((x) => !/^[0-9a-f]{64}$/.test(x))) throw fail(400, "Empreintes du fichier invalides.");
  const hash = createHash("sha256").update(pieces.join(",")).digest("hex");
  // Checked before a single byte is stored.
  const message = h("x-kasette-message");
  if (!message.startsWith(UPLOAD)) throw fail(400, "Message invalide.");
  const [list, at] = message.slice(UPLOAD.length).split(":");
  if (!(Math.abs(Date.now() - Number(at)) < BATCH_MS)) throw fail(401, "Autorisation expirée : publie à nouveau.");
  if (!list.split(",").includes(hash)) throw fail(403, "Ce fichier ne fait pas partie de la publication signée.");
  // The artist's own wallet signed the list: the signer is the account.
  const account = signer(message, h("x-kasette-signature"), h("x-kasette-publickey"));
  if (!account) throw fail(401, "Signature invalide.");
  useQuota(account, size, await mayPublish(account).catch(() => false), count);
  return { account, hash, kind, pieces };
}

async function upload(req) {
  const size = Number(req.headers["content-length"] ?? NaN);
  const { account, hash, kind, pieces } = await authorizeUpload(req, size);
  // One folder per account, the file named by its hash: the same file is stored once.
  const path = `${account.slice(-12)}/${hash}.${kind}`;
  await toSia(req, { size, kind, pieces, path });
  // A video podcast: its lighter versions are made afterwards (renditions.mjs).
  if (kind === "mp4") renditions.enqueue(path);
  return { url: `${PUBLIC_FILES}/${BUCKET}/${path}`, bytes: size };
}

/**
 * Streams a file into renterd, checking each 64 MB piece against the signed
 * list on the way; a bad piece stops it and drops what was stored. `req`: the
 * artist's upload, or another node's copy (mirror).
 */
async function toSia(req, { size, kind, pieces, path }) {
  let out;
  let remove;
  await new Promise((resolve, reject) => {
    if (LOCAL) {
      // Written beside its place, then renamed: a half-written file is never served.
      const final = localPath(`${BUCKET}/${path}`);
      const part = `${final}.part`;
      mkdirSync(dirname(final), { recursive: true });
      out = createWriteStream(part);
      remove = () => rm(part, { force: true }).catch(() => {});
      out.on("finish", () => (failed ? undefined : rename(part, final).then(resolve, () => reject(fail(500, "Écriture sur le disque impossible.")))));
      out.on("error", () => !failed && reject(fail(500, "Écriture sur le disque impossible.")));
    } else {
      const target = new URL(`${RENTERD}/api/worker/object/${path}?bucket=${encodeURIComponent(BUCKET)}`);
      remove = () => fetch(target, { method: "DELETE", headers: { Authorization: renterdAuth() } }).catch(() => {});
      out = httpRequest(target, { method: "PUT", headers: { Authorization: renterdAuth(), "Content-Length": size } }, (r) => {
        r.resume();
        r.on("end", () => (r.statusCode >= 200 && r.statusCode < 300 ? resolve() : reject(fail(502, `Envoi vers Sia impossible (${r.statusCode}).`))));
      });
      // Cutting the link to renterd after a bad piece is not renterd's fault.
      out.on("error", () => !failed && reject(fail(502, "Envoi vers Sia impossible : renterd injoignable.")));
    }
    let piece = createHash("sha256");
    let inPiece = 0;
    let index = 0;
    let total = 0;
    let head = Buffer.alloc(0);
    let failed = null;
    // On a bad piece: stop forwarding, drop what was stored, and read the rest
    // without keeping it, so the sender gets a clear answer, not a cut.
    const stop = (e) => {
      if (failed) return;
      failed = e;
      out.destroy();
      void remove();
      req.resume();
    };
    req.on("data", (chunk) => {
      if (failed) return;
      if (head.length < 8) {
        head = Buffer.concat([head, chunk.subarray(0, 8 - head.length)]);
        if (head.length >= 8 && !KINDS[kind](head)) return stop(fail(415, "Le contenu du fichier ne correspond pas à son type."));
      }
      total += chunk.length;
      if (total > size) return stop(fail(400, "Fichier plus long que annoncé."));
      // Hash the chunk piece by piece, checking each piece as soon as it is complete.
      let at = 0;
      while (at < chunk.length) {
        const take = Math.min(chunk.length - at, PIECE - inPiece);
        piece.update(chunk.subarray(at, at + take));
        inPiece += take;
        at += take;
        if (inPiece === PIECE || total === size) {
          if (piece.digest("hex") !== pieces[index]) return stop(fail(400, "Le fichier ne correspond pas à celui signé."));
          index += 1;
          piece = createHash("sha256");
          inPiece = 0;
        }
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once("drain", () => req.resume());
      }
    });
    req.on("end", () => {
      if (!failed && (total !== size || index !== pieces.length)) stop(fail(400, "Fichier incomplet."));
      if (failed) return reject(failed);
      out.end();
    });
    req.on("error", () => {
      stop(fail(400, "Envoi interrompu."));
      reject(failed);
    });
  });
}

/**
 * POST /mirror (roadmap, phase 16, step 4): copy a file another node stored,
 * so it stays readable if that node goes away. Same headers as /upload (the
 * artist's signed list, X-Kasette-Size), body { src }: the file's public Sia
 * link on the other node, and `from`, that node (a video's versions are then
 * copied from it rather than made again). Answers at once; the copy runs in the background,
 * checked piece by piece against the signed list like an upload.
 * GET /mirror?path=<account>/<file>: where a copy stands.
 */
const mirrors = new Map();
async function mirror(req) {
  const size = Number(req.headers["x-kasette-size"] ?? NaN);
  const { account, hash, kind, pieces } = await authorizeUpload(req, size);
  const path = `${account.slice(-12)}/${hash}.${kind}`;
  let raw = "";
  for await (const c of req) if ((raw += c).length > 4096) throw fail(413, "Demande trop longue.");
  const body = JSON.parse(raw || "{}");
  const src = String(body.src ?? "");
  // The node that stored it: a video's versions are copied from there, not made again.
  const origin = /^(https:\/\/[^\s/]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/.test(String(body.from ?? "")) ? String(body.from) : null;
  const ok = /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/.test(src) && src.endsWith(`/${path}`);
  if (!ok) throw fail(400, "Lien du fichier à copier invalide.");
  if (mirrors.get(path) === "copie") return { path, state: "copie" };
  const have = LOCAL ? existsSync(localPath(`${BUCKET}/${path}`)) : (await fetch(`${SIA_S3}/${BUCKET}/${path}`, { method: "HEAD" }).catch(() => null))?.ok;
  if (have) return mirrors.set(path, "fait"), { path, state: "fait" };
  mirrors.set(path, "copie");
  void (async () => {
    const from = await fetch(src);
    if (!from.ok || !from.body) throw new Error(`source ${from.status}`);
    await toSia(Readable.fromWeb(from.body), { size, kind, pieces, path });
    if (kind === "mp4") origin ? renditions.adoptFrom(path, origin, src) : renditions.enqueue(path);
  })().then(
    () => (mirrors.set(path, "fait"), console.log(`Copie faite : ${path}`)),
    (e) => (mirrors.set(path, "échec"), console.error(`Copie échouée (${path}) : ${e.message ?? e}`)),
  );
  return { path, state: "copie" };
}

/**
 * GET /media/<bucket>/<file>: a Sia file relayed for playback.
 *
 * renterd's S3 answers a byte range with "200" instead of "206 Partial
 * Content" (browsers then take the piece for the whole file), and each of
 * its answers takes 1 to 8 seconds (the data comes from several hosts). The
 * relay answers ranges properly and reads the file in 8 MB blocks, kept in
 * memory (512 MB at most, least recently used out first), always fetching
 * the next blocks ahead: playback flows, and jumping back or near a place
 * already heard is instant. Only the first jump to a new place waits on Sia.
 */
const BLOCK = 8 * 1024 * 1024;
const CACHE_BLOCKS = 64;
const AHEAD = 2;
const blocks = new Map();
const heads = new Map();

/** Size and type of a stored file (one HEAD, remembered). */
function headOf(upstream) {
  if (!heads.has(upstream)) {
    const p = fetch(upstream, { method: "HEAD" }).then((r) => {
      if (!r.ok) throw fail(r.status === 404 ? 404 : 502, "Fichier introuvable dans le stockage.");
      return { size: Number(r.headers.get("content-length")), type: r.headers.get("content-type") ?? "application/octet-stream" };
    });
    p.catch(() => heads.delete(upstream));
    heads.set(upstream, p);
  }
  return heads.get(upstream);
}

/** Block `i` of a file, from memory or from Sia. */
function blockOf(upstream, i, size) {
  const key = `${upstream}#${i}`;
  let p = blocks.get(key);
  if (p) {
    blocks.delete(key);
    blocks.set(key, p); // most recently used
    return p;
  }
  const end = Math.min(size, (i + 1) * BLOCK) - 1;
  p = fetch(upstream, { headers: { Range: `bytes=${i * BLOCK}-${end}` } }).then(async (r) => {
    if (!r.ok) throw fail(502, "Stockage injoignable.");
    return Buffer.from(await r.arrayBuffer());
  });
  p.catch(() => blocks.delete(key));
  blocks.set(key, p);
  while (blocks.size > CACHE_BLOCKS) blocks.delete(blocks.keys().next().value);
  return p;
}

/** Content type of a stored file, from its name. */
const TYPES = { mp3: "audio/mpeg", mp4: "video/mp4", kste: "application/octet-stream", jpg: "image/jpeg", png: "image/png", webp: "image/webp", txt: "text/plain; charset=utf-8" };

/** A file from this node's disk, with byte ranges (GET /files/… and /media/…). */
async function fromDisk(req, res, rel) {
  const file = localPath(rel);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return send(res, "*", 404, { error: "Fichier introuvable sur ce nœud." });
  const size = st.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let start = 0;
  let end = size - 1;
  if (m && m[1]) {
    start = Number(m[1]);
    if (m[2]) end = Math.min(end, Number(m[2]));
  } else if (m && m[2]) start = Math.max(0, size - Number(m[2]));
  if (start > end || start >= size) {
    res.writeHead(416, { "Content-Range": `bytes */${size}`, "Access-Control-Allow-Origin": "*" });
    return res.end();
  }
  res.writeHead(m ? 206 : 200, {
    "Content-Type": TYPES[rel.split(".").pop()] ?? "application/octet-stream",
    "Content-Length": end - start + 1,
    ...(m && { "Content-Range": `bytes ${start}-${end}/${size}` }),
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
    "Cache-Control": "public, max-age=3600",
  });
  if (req.method === "HEAD") return res.end();
  served(end - start + 1);
  createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
}

async function media(req, res, path) {
  if (LOCAL) return fromDisk(req, res, path.slice("/media/".length));
  const origin = req.headers.origin ?? "";
  const upstream = `${SIA_S3}/${path.slice("/media/".length)}`;
  try {
    const { size, type } = await headOf(upstream);
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    let start = 0;
    let end = size - 1;
    if (m && m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(end, Number(m[2]));
    } else if (m && m[2]) start = Math.max(0, size - Number(m[2]));
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}`, "Access-Control-Allow-Origin": "*" });
      return res.end();
    }
    res.writeHead(m ? 206 : 200, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      ...(m && { "Content-Range": `bytes ${start}-${end}/${size}` }),
      "Accept-Ranges": "bytes",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
      "Cache-Control": "public, max-age=3600",
    });
    if (req.method === "HEAD") return res.end();
    let closed = false;
    req.on("close", () => (closed = true));
    const last = Math.floor(end / BLOCK);
    for (let i = Math.floor(start / BLOCK); i <= last && !closed; i++) {
      // Fetch ahead while this block is sent.
      for (let k = 1; k <= AHEAD; k++) if ((i + k) * BLOCK < size) void blockOf(upstream, i + k, size).catch(() => {});
      const buf = await blockOf(upstream, i, size);
      const from = i === Math.floor(start / BLOCK) ? start - i * BLOCK : 0;
      const to = i === last ? end - i * BLOCK + 1 : buf.length;
      served(to - from);
      if (!res.write(buf.subarray(from, to))) await new Promise((r) => res.once("drain", r));
    }
    res.end();
  } catch (e) {
    if (res.headersSent) return res.destroy();
    send(res, origin, e.status ?? 502, { error: e.status ? e.message : "Stockage injoignable." });
  }
}

/**
 * Service measures (roadmap, phase 16, step 6), read by the treasury to share
 * the hosts' part between nodes:
 *   - bytes this node served through /media, per day (its own count);
 *   - how often each other node answered, per day, checked every 10 minutes:
 *     the treasury takes, for each node, the median of what the others saw,
 *     so a node cannot vouch for itself.
 * The node list is read on Kaspa (`kasette:node:1` announcements sent to the
 * registry address). GET /stats: all of it, public. Kept 40 days.
 */
const REGISTRY = process.env.KASETTE_REGISTRY_ADDRESS ?? TREASURY;
const SELF = (process.env.NODE_URL ?? "").replace(/\/$/, "");
const statsFile = join(DATA, "stats.json");
const stats = { served: {}, peers: {}, receipts: {}, ...(existsSync(statsFile) ? JSON.parse(readFileSync(statsFile, "utf8")) : {}) };
const today = () => new Date().toISOString().slice(0, 10);
/** Anonymous usage counts of the day (usage.mjs). */
const usageDay = () => ((stats.usage ??= {})[today()] ??= emptyDay());
let activeDay = "";
let activeTags = new Set();
/** Counts an account as active today, once (only a short hash, in memory). */
function seenAccount(account) {
  if (activeDay !== today()) {
    activeDay = today();
    activeTags = new Set();
  }
  const tag = accountTag(account);
  if (activeTags.has(tag)) return;
  activeTags.add(tag);
  usageDay().active++;
}
function served(bytes) {
  stats.served[today()] = (stats.served[today()] ?? 0) + bytes;
}
function saveStats() {
  const keep = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
  for (const d of Object.keys(stats.served)) if (d < keep) delete stats.served[d];
  for (const days of Object.values(stats.peers)) for (const d of Object.keys(days)) if (d < keep) delete days[d];
  for (const d of Object.keys(stats.receipts)) if (d < keep) delete stats.receipts[d];
  pruneUsage(stats.usage ??= {});
  writeFileSync(statsFile, JSON.stringify(stats));
}
async function peerUrls() {
  const r = await fetch(`${API}/addresses/${encodeURIComponent(REGISTRY)}/full-transactions?limit=500&resolve_previous_outpoints=light`);
  if (!r.ok) return [];
  const latest = new Map();
  const txs = (await r.json()).filter((tx) => tx.is_accepted).sort((a, b) => (a.block_time ?? 0) - (b.block_time ?? 0));
  for (const tx of txs) {
    const t = text(tx.payload);
    if (!t.startsWith("kasette:node:1:")) continue;
    try {
      const j = JSON.parse(t.slice("kasette:node:1:".length));
      latest.set(sender(tx), j.off || typeof j.u !== "string" ? null : j.u.replace(/\/$/, ""));
    } catch {}
  }
  return [...new Set([...latest.values()].filter((u) => u && /^https:\/\//.test(u) && u !== SELF))];
}
async function checkPeers() {
  const urls = await peerUrls().catch(() => []);
  await Promise.all(
    urls.map(async (u) => {
      const ok = await fetch(`${u}/health`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false);
      const day = ((stats.peers[u] ??= {})[today()] ??= [0, 0]);
      day[0] += ok ? 1 : 0;
      day[1] += 1;
    }),
  );
  saveStats();
}
/**
 * POST /receipt { message, signature, publicKey }: a listener's signed count of
 * the time they listened through this node on a day
 * (`kasette:receipt:1:<node url>:<day>:<seconds>:<time>`, see
 * src/lib/gateway/receipts.ts). The highest count per listener and day is
 * kept, with its signature, for the treasury to check again.
 */
/** Listeners kept per day in the receipts: past it, new ones are refused (old ones still update). */
const MAX_RECEIPTS_PER_DAY = 20_000;
async function receipt(b) {
  const message = String(b.message ?? "");
  const m = message.match(/^kasette:receipt:1:(.+):(\d{4}-\d{2}-\d{2}):(\d+):(\d+)$/);
  if (!m) throw fail(400, "Reçu invalide.");
  const [, node, day, secs, at] = m;
  if (SELF && node !== SELF) throw fail(400, "Ce reçu concerne un autre nœud.");
  if (!(Math.abs(Date.now() - Number(at)) < FRESH_MS) || (day !== today() && day !== new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))) throw fail(401, "Reçu expiré.");
  const listener = signer(message, b.signature, b.publicKey);
  if (!listener) throw fail(401, "Signature invalide.");
  // Only a subscriber's built-in wallet counts: made-up keys cannot inflate the measures.
  const account = (await ownerOf(listener).catch(() => null)) ?? listener;
  if (!account || !(await subscribed(account).catch(() => false))) throw fail(402, "Reçu ignoré : abonnement requis.");
  const known = stats.receipts[day] ?? {};
  if (!known[listener] && Object.keys(known).length >= MAX_RECEIPTS_PER_DAY) throw fail(429, "Trop de reçus aujourd'hui.");
  const seconds = Math.min(Number(secs), 86_400);
  const byDay = (stats.receipts[day] ??= {});
  if ((byDay[listener]?.s ?? -1) < seconds) byDay[listener] = { s: seconds, m: message, g: String(b.signature), k: String(b.publicKey) };
  return { ok: true };
}

setInterval(() => void checkPeers(), 10 * 60_000).unref();
setTimeout(() => void checkPeers(), 30_000).unref();
setInterval(saveStats, 60_000).unref();

/**
 * Requests per address and per minute: a flood from one machine slows
 * nothing else and doesn't hammer the Kaspa API. Behind Caddy (a private
 * address), the visitor's address comes from X-Forwarded-For.
 */
const LIMITS = {
  media: 1200,
  other: 120,
  vaultRead: Number(process.env.KASETTE_LIMIT_VAULT_READ ?? 60),
  vaultWrite: Number(process.env.KASETTE_LIMIT_VAULT_WRITE ?? 10),
};
const hits = new Map();
const PRIVATE = /^(::ffff:)?(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)|^::1$/;
function visitor(req) {
  const peer = req.socket.remoteAddress ?? "";
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
  return PRIVATE.test(peer) && forwarded ? forwarded : peer;
}
function overLimit(req, kind) {
  const key = `${visitor(req)}|${kind}`;
  const minute = Math.floor(Date.now() / 60_000);
  const h = hits.get(key);
  if (!h || h.minute !== minute) {
    if (hits.size > 50_000) hits.clear();
    hits.set(key, { minute, n: 1 });
    return false;
  }
  return ++h.n > LIMITS[kind];
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin ?? "";
  if (req.method === "OPTIONS") return send(res, origin, 204, {});
  const path = new URL(req.url, "http://x").pathname;
  const kind =
    path.startsWith("/media/") || path.startsWith("/files/")
      ? "media"
      : path === "/vault"
        ? req.method === "GET" || req.method === "HEAD"
          ? "vaultRead"
          : "vaultWrite"
        : "other";
  if (path !== "/health" && overLimit(req, kind)) {
    res.writeHead(429, { "Retry-After": "60", "Access-Control-Allow-Origin": "*" });
    return res.end();
  }
  if ((req.method === "GET" || req.method === "HEAD") && path.startsWith("/media/") && !path.includes("..")) return void media(req, res, path);
  if (LOCAL && (req.method === "GET" || req.method === "HEAD") && path.startsWith("/files/") && !path.includes("..")) return void fromDisk(req, res, path.slice("/files/".length));
  if (req.method === "GET" && path === "/stats") return send(res, "*", 200, { name: process.env.NODE_NAME ?? "Nœud Kasette", operator: OPERATOR, ...stats });
  if (req.method === "GET" && path === "/mirror") {
    const p = new URL(req.url, "http://x").searchParams.get("path") ?? "";
    return send(res, "*", 200, { path: p, state: mirrors.get(p) ?? null });
  }
  if (req.method === "POST" && (path === "/upload" || path === "/upload/check" || path === "/mirror")) {
    try {
      if (path === "/mirror") return send(res, origin, 202, await mirror(req));
      if (path === "/upload/check") return send(res, origin, 200, (await authorizeUpload(req, Number(req.headers["x-kasette-size"] ?? NaN), false), { ok: true }));
      return send(res, origin, 200, await upload(req));
    } catch (e) {
      send(res, origin, e.status ?? 500, { error: e.status ? e.message : "Erreur de la passerelle." });
      // Shown in the gateway's window: why an upload was refused.
      console.error(`Envoi refusé (${e.status ?? 500}) : ${e.status ? e.message : e}`);
      return;
    }
  }
  // The versions of a podcast video, as they become ready (renditions.mjs).
  if (req.method === "GET" && path === "/health") return send(res, "*", 200, await routes["GET /health"]());
  // The addresses this node already funded: peers read it to offer one credit each.
  if (req.method === "GET" && path === "/grants") return send(res, "*", 200, { grants: grants.map((g) => g.to) });
  if (req.method === "GET" && path === "/relay") return send(res, "*", 200, relayedBy(new URL(req.url, "http://x").searchParams));
  if (req.method === "GET" && path === "/rates") {
    const [r, kas] = await Promise.all([rates(), kasUsd()]);
    return r.rates ? send(res, "*", 200, { date: r.date, rates: r.rates, kasUsd: kas }) : send(res, "*", 503, { error: "rates unavailable" });
  }
  // Studio: metadata from a pasted music link (Spotify/Deezer/SoundCloud/YouTube),
  // never the audio itself.
  if (req.method === "GET" && path === "/metadata") {
    try {
      return send(res, "*", 200, await fetchMetadata(new URL(req.url, "http://x").searchParams.get("url") ?? ""));
    } catch (e) {
      return send(res, "*", e.status ?? 500, { error: e.status ? e.message : "Erreur de métadonnées." });
    }
  }
  // Public aggregates of the listening committee's votes (never who voted).
  if (req.method === "GET" && path === "/pitch/votes") {
    const by = new Map();
    for (const v of pitchVotes) {
      const row = by.get(v.pitchId) ?? { pitchId: v.pitchId, listening: 0, selected: 0, rejected: 0, total: 0 };
      row[v.vote] = (row[v.vote] ?? 0) + 1;
      row.total++;
      by.set(v.pitchId, row);
    }
    return send(res, "*", 200, { votes: [...by.values()] });
  }
  if (req.method === "GET" && path === "/pitch/committee") {
    if (!rescueAllowed(req)) return send(res, "*", 403, { error: "Réservé à l'opérateur du nœud." });
    return send(res, "*", 200, { members: committee.members });
  }
  if (req.method === "GET" && path === "/presence") return send(res, "*", 200, presentNow());
  if (req.method === "GET" && path === "/vault") {
    const id = new URL(req.url, "http://x").searchParams.get("id") ?? "";
    const v = VAULT_ID.test(id) ? vault[id] : undefined;
    return v ? send(res, "*", 200, { blob: v.blob }) : send(res, "*", 404, { error: "Aucune sauvegarde." });
  }
  // Curator export: latest pitches (JSON), with the node's operator token.
  if (req.method === "GET" && path === "/pitch") {
    if (!rescueAllowed(req)) return send(res, "*", 403, { error: "Réservé à l'opérateur du nœud." });
    return send(res, "*", 200, {
      pitches: pitchEntries.slice(-500).map((p) => ({
        id: p.id,
        account: p.account,
        releaseId: p.releaseId,
        text: p.text,
        at: p.at,
        status: pitchStatuses[p.id]?.status ?? "received",
      })),
    });
  }
  if (req.method === "GET" && path === "/relay/anchors") return send(res, "*", 200, anchors.slice(-500));
  if (req.method === "GET" && path === "/relay/usage") {
    const account = new URL(req.url, "http://x").searchParams.get("account") ?? "";
    const tier = /^kaspa(test)?:[a-z0-9]{61,63}$/.test(account) ? await relayTier(account).catch(() => (FREE_ACCESS ? "FREE" : null)) : null;
    return send(res, "*", 200, tier ? { tier, ...usage(relayed, account, tier, Date.now()) } : { tier: null });
  }
  if (req.method === "GET" && path === "/renditions") return send(res, "*", 200, renditions.list(new URL(req.url, "http://x").searchParams.get("src")));
  const route = routes[`${req.method} ${new URL(req.url, "http://x").pathname}`];
  if (!route) return send(res, origin, 404, { error: "Introuvable." });
  try {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 64_000) throw fail(413, "Demande trop grosse.");
    }
    send(res, origin, 200, await route(raw ? JSON.parse(raw) : {}, req));
  } catch (e) {
    send(res, origin, e.status ?? 500, { error: e.status ? e.message : "Erreur de la passerelle." });
    if (!e.status) console.error(e);
  }
});
// Node cuts any request after 5 minutes by default; a big video to Sia takes
// far longer (about 1 MB/s on the test network). A silent socket still times out.
// ---------- réplication autonome ----------
/**
 * Peers this node may copy from: KASETTE_PEERS="https://noeud1.kasette.app,https://…".
 * Every KASETTE_SYNC_HOURS (6 by default), the node pulls the files of the
 * releases it lacks, so a node that was offline during a publication catches up
 * on its own — no artist, no browser, no manual step.
 */
const PEERS = (process.env.KASETTE_PEERS ?? "")
  .split(",")
  .map((p) => p.trim().replace(/\/+$/, ""))
  .filter((p) => /^https?:\/\//.test(p));
const SYNC_HOURS = Number(process.env.KASETTE_SYNC_HOURS ?? 6);
const SYNC_MAX_FILES = Number(process.env.KASETTE_SYNC_MAX ?? 200);

async function hasObject(key) {
  if (LOCAL) return existsSync(localPath(`${BUCKET}/${key}`));
  const r = await fetch(`${RENTERD}/api/worker/object/${encodeURIComponent(key)}?bucket=${encodeURIComponent(BUCKET)}`, {
    method: "HEAD",
    headers: { Authorization: renterdAuth() },
  }).catch(() => null);
  return Boolean(r?.ok);
}

async function storeObject(res, key) {
  if (LOCAL) {
    const final = localPath(`${BUCKET}/${key}`);
    const part = `${final}.part`;
    mkdirSync(dirname(final), { recursive: true });
    await new Promise((resolve, reject) => {
      const out = createWriteStream(part);
      out.on("finish", () => rename(part, final).then(resolve, reject));
      out.on("error", reject);
      Readable.fromWeb(res.body).pipe(out);
    });
    return true;
  }
  const body = Buffer.from(await res.arrayBuffer());
  const r = await fetch(`${RENTERD}/api/worker/object/${encodeURIComponent(key)}?bucket=${encodeURIComponent(BUCKET)}`, {
    method: "PUT",
    headers: { Authorization: renterdAuth(), "Content-Length": String(body.length) },
    body,
  });
  return r.ok;
}

async function copyFromPeer(key, peers) {
  for (const peer of peers) {
    try {
      const r = await fetch(`${peer}/files/${BUCKET}/${key}`);
      if (!r.ok) continue;
      return await storeObject(r, key);
    } catch {
      // Peer unreachable: the next one may have it.
    }
  }
  return false;
}

/**
 * Peers to copy from: KASETTE_PEERS when set, otherwise the nodes announced on
 * chain — so a new node needs no configuration at all.
 */
async function peerList() {
  if (PEERS.length) return PEERS;
  try {
    const txs = await (await fetch(`${API}/addresses/${encodeURIComponent(TREASURY)}/full-transactions?limit=200&resolve_previous_outpoints=light`)).json();
    const urls = new Set();
    for (const tx of txs) {
      const t = text(tx.payload ?? "");
      if (!t.startsWith("kasette:node:1:")) continue;
      try {
        const j = JSON.parse(t.slice("kasette:node:1:".length));
        if (typeof j.u === "string" && /^https?:\/\//.test(j.u)) urls.add(j.u.replace(/\/+$/, ""));
      } catch {}
    }
    const self = (process.env.NODE_URL ?? "").replace(/\/+$/, "");
    return [...urls].filter((u) => u !== self);
  } catch {
    return [];
  }
}

async function syncCatalogue() {
  const peers = await peerList();
  if (!peers.length) return;
  try {
    const txs = await (await fetch(`${API}/addresses/${encodeURIComponent(TREASURY)}/full-transactions?limit=200&resolve_previous_outpoints=light`)).json();
    const releases = [];
    for (const tx of txs) {
      const t = text(tx.payload ?? "");
      if (!t.startsWith("kasette:release:1:")) continue;
      try {
        releases.push(JSON.parse(t.slice("kasette:release:1:".length)));
      } catch {}
      if (releases.length >= 40) break;
    }
    let copied = 0;
    let tried = 0;
    for (const data of releases) {
      for (const { key } of releaseFiles(data)) {
        if (tried >= SYNC_MAX_FILES) break;
        tried++;
        if (await hasObject(key)) continue;
        if (await copyFromPeer(key, peers)) copied++;
      }
    }
    if (copied) console.log(`[sync] ${copied} fichier(s) récupéré(s) depuis les pairs`);
  } catch (e) {
    console.warn(`[sync] ${e.message}`);
  }
}

server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url, "http://x").pathname === "/town") return townSocket(req, socket, head);
  socket.destroy();
});
server.requestTimeout = 0;
server.setTimeout(10 * 60_000);
// Autonomous catch-up: a node that was offline during a publication pulls what
// it lacks from its peers, once at start then every SYNC_HOURS.
server.on("listening", () => {
  if (!HOSTING) return;
  // SYNC_START lets a test node catch up at once instead of waiting a minute.
  const start = Number(process.env.KASETTE_SYNC_START ?? 60);
  setTimeout(syncCatalogue, Math.max(0, start) * 1000);
  setInterval(syncCatalogue, Math.max(1, SYNC_HOURS) * 3_600_000);
});
server.listen(PORT, () => console.log(`Kasette key gateway on http://127.0.0.1:${PORT} (${NETWORK}) · fichiers : ${LOCAL ? `disque (${FILES})` : RENTERD_PASSWORD ? "Sia" : "aucun"}`));

