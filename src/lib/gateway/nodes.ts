/**
 * Which Kasette node to talk to (roadmap, phase 16, step 1). Candidates:
 * the nodes admitted on Kaspa (lib/kaspa/testnet/nodes.ts),
 * then the built-in ones (NEXT_PUBLIC_KASETTE_GATEWAY_URL, comma-separated:
 * the test node, a Flux node kept as a fallback). Each is checked on
 * /health; the fastest that answers is used, and a node that fails is set
 * aside for a minute while the next one takes over.
 */
import { kaspa } from "@/lib/kaspa";
import { listNodes } from "@/lib/kaspa/testnet/nodes";
import { tr } from "@/lib/i18n";

export type NodeInfo = { url: string; name: string; source: "registre" | "intégré"; operator?: string; sia?: string };
export type NodeStatus = NodeInfo & { up: boolean; ms?: number; hosting?: boolean; /** The node names another wallet than the one that announced it: not used. */ notTheirs?: boolean };

/** Built-in nodes, in order of preference. */
export const BUILT_IN: NodeInfo[] = (process.env.NEXT_PUBLIC_KASETTE_GATEWAY_URL || "http://127.0.0.1:8787")
  .split(",")
  .map((u) => u.trim().replace(/\/+$/, ""))
  .filter(Boolean)
  .map((url, i) => ({ url, name: i === 0 ? tr("err.builtInNode") : tr("err.backupNode", { a: i }), source: "intégré" as const }));

/** Public address of the Sia storage of the built-in node, as written in older links. */
export const BUILT_IN_SIA = process.env.NEXT_PUBLIC_KASETTE_SIA_PUBLIC_URL || "http://127.0.0.1:8080";

const CHECK_MS = 2500;
const FRESH_MS = 60_000;
const DOWN_MS = 60_000;

let known: NodeInfo[] = [...BUILT_IN];
let checked: { at: number; list: Promise<NodeStatus[]> } | null = null;
const downUntil = new Map<string, number>();
/** The node in use, known synchronously for media links (see mediaUrl). */
let current: string = BUILT_IN[0]?.url ?? "";
/** Nodes that answered at the last check (for media links, known synchronously). */
let upNow = new Map<string, NodeStatus>();
/** Each node's public Sia address, learnt from its /health. */
const siaOf = new Map<string, string>(BUILT_IN[0] ? [[BUILT_IN[0].url, BUILT_IN_SIA]] : []);

async function registryNodes(): Promise<NodeInfo[]> {
  if (!kaspa.reviews) return [];
  try {
    const list = await kaspa.reviews.list();
    const nodes = (await listNodes(list.council)).filter((n) => n.admitted);
    return nodes.map((n) => ({ url: n.url, name: n.name, source: "registre" as const, operator: n.operator, sia: n.sia }));
  } catch {
    return [];
  }
}

async function check(node: NodeInfo): Promise<NodeStatus> {
  const t0 = performance.now();
  try {
    const res = await fetch(`${node.url}/health`, { signal: AbortSignal.timeout(CHECK_MS), cache: "no-store" });
    const j = (await res.json()) as { sia?: boolean; siaPublic?: string; operator?: string | null; name?: string };
    // An announced node must name, itself, the wallet that announced it:
    // otherwise anyone could announce someone else's server and be paid for it.
    if (node.source === "registre" && j.operator !== node.operator) return { ...node, up: false, notTheirs: true };
    const sia = node.sia ?? j.siaPublic;
    if (sia) siaOf.set(node.url, sia.replace(/\/+$/, ""));
    // A built-in node shows the name it gives itself ("Noeud Kasette 3"),
    // not its slot in the fallback list ("Nœud de secours 1").
    const named = node.source === "intégré" && j.name?.trim() ? j.name.trim().slice(0, 60) : node.name;
    return { ...node, name: named, sia, up: res.ok, ms: Math.round(performance.now() - t0), hosting: Boolean(j.sia) };
  } catch {
    return { ...node, up: false };
  }
}

/** Every candidate node with its state (checked at most once a minute). */
export function nodeStatuses(force = false): Promise<NodeStatus[]> {
  if (!force && checked && Date.now() - checked.at < FRESH_MS) return checked.list;
  const list = (async () => {
    const fromChain = await registryNodes();
    // The registry first; a built-in node also announced is listed once.
    known = [...fromChain, ...BUILT_IN.filter((b) => !fromChain.some((n) => n.url === b.url))];
    const statuses = await Promise.all(known.map(check));
    upNow = new Map(statuses.filter((n) => n.up).map((n) => [n.url, n]));
    return statuses;
  })();
  checked = { at: Date.now(), list };
  return list;
}

/** Nodes to try, best first: up, not set aside, fastest. `hosting`: only those that store on Sia. */
export async function candidates(opts: { hosting?: boolean } = {}): Promise<string[]> {
  const list = await nodeStatuses();
  const now = Date.now();
  const usable = list
    .filter((n) => n.up && (downUntil.get(n.url) ?? 0) < now && (!opts.hosting || n.hosting))
    .sort((a, b) => (a.ms ?? 1e9) - (b.ms ?? 1e9))
    .map((n) => n.url);
  if (usable[0]) current = usable[0];
  // Nothing answers: still try them all, in case the check was unlucky.
  return usable.length ? usable : known.map((n) => n.url);
}

/** A node failed a request: set it aside for a minute. */
export function setAside(url: string) {
  downUntil.set(url, Date.now() + DOWN_MS);
}

/**
 * Where to play a file from. A Sia file is read through the relay of the
 * node that stores it (its links start with that node's public Sia address):
 * the relay answers byte ranges as browsers expect. If that node is down,
 * another hosting node that copied it serves it. Other links are kept.
 */
export function mediaUrl(url: string): string {
  const out = pickMedia(legacyLink(url));
  const node = [...siaOf.keys()].find((n) => out.startsWith(`${n}/media/`));
  if (node) lastMediaNode = node;
  return out;
}

/** The node that served the latest media link (credited for listening, see receipts.ts). */
let lastMediaNode: string | null = null;
export const servingNode = () => lastMediaNode;

/**
 * Until 18 Nov. 2026 the nodes signed their file links with a name that was
 * never created (noeudN.kasette.app). Releases keep those links on chain: they
 * are read through the node's real address.
 */
const LEGACY_FILES: Record<string, string> = {
  "https://noeud3.kasette.app/files/": "https://b3gl56um0hcvn5f91q7kn7noco.ingress.jjozzietech.com.au/files/",
  "https://noeud4.kasette.app/files/": "https://s7814u7edtef17j1dagn3n376g.ingress.zencloud.eu/files/",
  "https://noeud5.kasette.app/files/": "https://uv7tf5ljd5cd3afr7r5tqvdh28.ingress.zencloud.eu/files/",
};
function legacyLink(url: string): string {
  for (const [from, to] of Object.entries(LEGACY_FILES)) if (url.startsWith(from)) return to + url.slice(from.length);
  return url;
}

function pickMedia(url: string): string {
  for (const [node, sia] of siaOf) {
    if (!url.startsWith(`${sia}/`)) continue;
    const rest = url.slice(sia.length + 1);
    // Its node is down: another hosting node may hold a copy (phase 16, step 4).
    const usable = (n: string) => upNow.has(n) && (downUntil.get(n) ?? 0) < Date.now();
    if (upNow.size && !usable(node)) {
      const other = [...upNow.values()].filter((n) => n.hosting && usable(n.url)).sort((a, b) => (a.ms ?? 1e9) - (b.ms ?? 1e9))[0];
      if (other) return `${other.url}/media/${rest}`;
    }
    return `${node}/media/${rest}`;
  }
  return url;
}

/** The node that stores a Sia file (for its video qualities), else the one in use. */
export function nodeFor(url: string): string {
  for (const [node, sia] of siaOf) if (url.startsWith(`${sia}/`)) return node;
  return current;
}

/**
 * The nodes a key deposit reaches, as one string. The studios keep it per
 * release: a node replaced by another (same count, different set) must
 * trigger a new split too, so it is the list of addresses, not their number.
 */
export const nodeSet = async () => (await candidates()).slice(0, 7).sort().join(",");

/** Where the studios keep, per release, the node set its keys were split for. */
export const shareMark = (txId: string) => `kasette.keys.share.${txId}`;
