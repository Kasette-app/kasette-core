/**
 * The key gateway (roadmap, phase 8; server in gateway/). Encrypted tracks
 * are useless without their keys: the artist deposits them, and the gateway
 * hands a key only to a subscriber with an active pass. Requests are signed
 * by the user's built-in wallet, so there is no Kastle prompt per track.
 */
import { kastleSendError, requireKastle } from "@/lib/kaspa/testnet/kastle";
import { NO_SESSION_WALLET, signWithSession } from "@/lib/kaspa/testnet/sessionWallet";
import { combine, isShare, newGeneration, split } from "@/lib/crypto/shamir";
import { candidates, nodeStatuses, setAside } from "./nodes";
import { tr } from "@/lib/i18n";

/** Nodes a release's key parts are spread over. */
const MAX_KEY_NODES = 7;

// Several Kasette nodes (roadmap, phase 16): see ./nodes.ts for the choice.
export { mediaUrl, nodeFor } from "./nodes";

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** POST to one node; a node that does not answer (or fails) is set aside. */
async function postTo<T>(node: string, path: string, body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${node}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    setAside(node);
    throw Object.assign(new Error(tr("err.kasetteNodeUnreachable")), { down: true });
  }
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status >= 500) setAside(node);
  if (!res.ok) throw Object.assign(new Error(j.error ?? tr("err.kasetteNodeError", { a: res.status })), { status: res.status, down: res.status >= 500 });
  return j;
}

export type PitchStatus = "received" | "listening" | "selected" | "rejected";
export type MyPitch = { id: string; releaseId: string; text: string; at: number; status: PitchStatus };

/** The artist's own pitches, read back from the first node that answers. */
export async function myPitches(): Promise<MyPitch[]> {
  const message = `kasette:pitch-mine:1:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  for (const node of await candidates()) {
    try {
      const r = await postTo<{ pitches: MyPitch[] }>(node, "/pitch/mine", { message, signature, publicKey });
      return r.pitches;
    } catch {
      /* try the next node */
    }
  }
  return [];
}

export type CommitteePitch = { id: string; releaseId: string; text: string; at: number };
export type PitchVote = "listening" | "selected" | "rejected";
export type PitchVoteAggregate = { pitchId: string; listening: number; selected: number; rejected: number; total: number };

/** Is the connected account a member of the listening committee? */
export async function committeeMember(): Promise<boolean> {
  const message = `kasette:committee-mine:1:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  for (const node of await candidates()) {
    try {
      const r = await postTo<{ member: boolean }>(node, "/pitch/committee/mine", { message, signature, publicKey });
      return r.member;
    } catch {
      /* next node */
    }
  }
  return false;
}

/** Open pitches (committee members only). */
export async function committeePitches(): Promise<CommitteePitch[]> {
  const message = `kasette:pitch-open:1:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  for (const node of await candidates()) {
    try {
      const r = await postTo<{ pitches: CommitteePitch[] }>(node, "/pitch/open", { message, signature, publicKey });
      return r.pitches;
    } catch {
      /* next node */
    }
  }
  return [];
}

/** Public aggregates: counts only, never who voted. */
export async function pitchVotes(): Promise<PitchVoteAggregate[]> {
  for (const node of await candidates()) {
    try {
      const r = await fetch(`${node}/pitch/votes`).then((x) => x.json());
      if (Array.isArray(r?.votes)) return r.votes as PitchVoteAggregate[];
    } catch {
      /* next node */
    }
  }
  return [];
}

/** Signs and sends one committee vote. */
export async function votePitch(pitchId: string, vote: PitchVote): Promise<void> {
  const message = `kasette:pitch-vote:1:${pitchId}:${vote}:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  const results = await Promise.allSettled((await candidates()).map((node) => postTo(node, "/pitch/vote", { pitchId, vote, message, signature, publicKey })));
  if (!results.some((r) => r.status === "fulfilled")) throw new Error(tr("err.voteNotRecordedThe"));
}

/**
 * Artist side: submits an editorial pitch (the Friday cassette, playlists).
 * Signed once by either wallet; the first node that accepts keeps it, and the
 * others follow, so one unavailable node does not lose the application.
 */
export async function submitPitch(release: string, text: string): Promise<void> {
  const digest = await sha256Hex(text);
  const message = `kasette:pitch:1:${release}:${digest}:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  const nodes = await candidates();
  const results = await Promise.allSettled(nodes.map((node) => postTo(node, "/pitch", { releaseId: release, text, message, signature, publicKey })));
  if (!results.some((r) => r.status === "fulfilled")) throw new Error(tr("err.couldnTSendThe"));
}

/**
 * Artist side: deposits the keys of a release (track index → key). Right
 * after publishing, the upload permit already signed proves who it is;
 * otherwise Kastle asks for one signature.
 */
export type DepositOptions = {
  /**
   * Refuse rather than fall back to whole keys when fewer than 3 nodes
   * answer: a re-split during an outage would put the key, whole, on each of
   * the two nodes left, which is exactly what the parts avoid.
   */
  requireSplit?: boolean;
};

export async function depositKeys(release: string, keys: Record<number, string>, permit?: UploadPermit, opts: DepositOptions = {}): Promise<{ nodes: number; k: number }> {
  const nodes = (await candidates()).slice(0, MAX_KEY_NODES);
  // From 3 nodes, each one gets only a part of each key (phase 16, step 5).
  const k = nodes.length >= 3 ? Math.floor(nodes.length / 2) + 1 : 0;
  if (opts.requireSplit && k === 0) {
    throw new Error(tr("err.atLeast3Reachable", { a: nodes.length, b: nodes.length > 1 ? "ent" : "" }));
  }
  // One generation for the whole deposit: a retry replaces the previous parts
  // instead of leaving two splits of the same key to be mixed at listening time.
  const gen = k ? newGeneration() : "";
  const perNode: Record<number, string>[] = nodes.map(() => ({}));
  for (const [i, key] of Object.entries(keys)) {
    const parts = k ? split(key, nodes.length, k, { gen }) : nodes.map(() => key);
    parts.forEach((part, n) => (perNode[n]![Number(i)] = part));
  }
  let proof: object = permit ?? {};
  if (!permit) {
    const digests = await Promise.all(perNode.map((m) => sha256Hex(JSON.stringify(m))));
    const message = `kasette:keys:3:${release}:${[...new Set(digests)].join(",")}:${Date.now()}`;
    // Either wallet signs: Kastle (a window) or the built-in Kasette wallet
    // (silent, which lets the studio retry a failed deposit on its own).
    const { publicKey, signature } = await signWithSession(message).catch((e) => {
      throw kastleSendError(e);
    });
    proof = { message, signature, publicKey };
  }
  const results = await Promise.allSettled(nodes.map((node, n) => postTo(node, "/keys", { release, keys: perNode[n], ...proof })));
  const kept = results.filter((r) => r.status === "fulfilled").length;
  const need = Math.max(1, k);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  // Enough nodes must keep their part for the key to be found again.
  if (kept < need) {
    const why = failed?.reason instanceof Error ? ` ${failed.reason.message}` : tr("err.tryAgainInA");
    throw new Error(tr("err.keysHandedToNode", { a: kept, b: kept > 1 ? "s" : "", c: need, d: why }));
  }
  // How the keys are spread now: the studio remembers it, and re-splits when
  // the set of reachable nodes has changed since (a node joined or left).
  return { nodes: kept, k };
}

/**
 * Withdraws a release from the Kasette nodes: their share of the keys is
 * destroyed (without the keys the ciphertext is noise) and the files they hold
 * for it are deleted. The chain record cannot be removed; the studio hides it
 * from the catalogue with a signed edit before calling this.
 */
export async function eraseRelease(release: string): Promise<{ files: number }> {
  const message = `kasette:erase:1:${release}:${Date.now()}`;
  // Either wallet signs: Kastle, or the built-in Kasette wallet.
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  const nodes = (await candidates()).slice(0, MAX_KEY_NODES);
  let files = 0;
  let answered = 0;
  const results = await Promise.allSettled(nodes.map((node) => postTo<{ ok: boolean; files?: number }>(node, "/erase", { release, message, signature, publicKey })));
  for (const r of results) {
    if (r.status === "fulfilled") {
      answered++;
      files += r.value.files ?? 0;
    }
  }
  if (answered === 0) throw new Error(tr("err.noKasetteNodeCould"));
  return { files };
}

/**
 * Asks every hosting Kasette node to pull a release's files from where they
 * live now. Once copied, the node serves them on its own: the artist's machine
 * can be off and listeners still hear the release.
 */
export async function replicateRelease(release: string): Promise<{ nodes: number; files: number }> {
  const message = `kasette:fetch:1:${release}:${Date.now()}`;
  const { publicKey, signature } = await signWithSession(message).catch((e) => {
    throw kastleSendError(e);
  });
  const nodes = await candidates({ hosting: true });
  let ok = 0;
  let files = 0;
  const results = await Promise.allSettled(nodes.map((node) => postTo<{ files?: number }>(node, "/fetch", { release, message, signature, publicKey })));
  for (const r of results) {
    if (r.status === "fulfilled") {
      ok++;
      files += r.value.files ?? 0;
    }
  }
  if (ok === 0) throw new Error(tr("err.noNodeCouldFetch"));
  return { nodes: ok, files };
}

/** Whether the gateway can host files on Sia (renterd configured). */
export async function siaHosting(): Promise<boolean> {  return (await nodeStatuses()).some((n) => n.up && n.hosting);
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** A publication's upload permit: the list of its files, signed once in Kastle. */
export type UploadPermit = { message: string; signature: string; publicKey: string };

/** Size of the pieces a file is fingerprinted by (the gateway checks each one as it streams). */
const PIECE = 64 * 1024 * 1024;
const asBlob = (f: Blob | Uint8Array) => (f instanceof Blob ? f : new Blob([f as Uint8Array<ArrayBuffer>]));

/**
 * A file's id: the SHA-256 of its 64 MB pieces' SHA-256. Read piece by piece,
 * so a 4 GB video is never held in memory whole.
 */
const prints = new WeakMap<object, Promise<{ id: string; pieces: string[] }>>();
function fingerprint(file: Blob | Uint8Array): Promise<{ id: string; pieces: string[] }> {
  // Signing and sending both need it: a big video is read once, not twice.
  let p = prints.get(file);
  if (!p) prints.set(file, (p = computePrint(asBlob(file))));
  return p;
}
async function computePrint(file: Blob): Promise<{ id: string; pieces: string[] }> {
  const pieces: string[] = [];
  for (let at = 0; at < file.size || at === 0; at += PIECE) {
    pieces.push(hex(await crypto.subtle.digest("SHA-256", await file.slice(at, at + PIECE).arrayBuffer())));
    if (file.size === 0) break;
  }
  const id = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pieces.join(","))));
  return { id, pieces };
}

/** Artist side: one Kastle signature for every file of a publication. */
export async function signUploads(files: (Blob | Uint8Array)[]): Promise<UploadPermit> {
  const ids = await Promise.all(files.map((f) => fingerprint(f)));
  const message = `kasette:upload:2:${ids.map((p) => p.id).join(",")}:${Date.now()}`;
  const kastle = requireKastle();
  const [{ publicKey }, signature] = await Promise.all([kastle.getAccount(), kastle.signMessage(message)]).catch((e) => {
    throw kastleSendError(e);
  });
  return { message, signature, publicKey };
}

/** What kind of file it is, from its first bytes (the gateway checks it again). */
async function kindOf(file: Blob): Promise<"kste" | "mp3" | "mp4" | "jpg" | "png" | "webp" | "txt"> {
  if (file.type.startsWith("text/")) return "txt";
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (text(0, 4) === "KSTE") return "kste";
  if (text(4, 8) === "ftyp") return "mp4";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "webp";
  // Plain UTF-8 lyrics: printable bytes only (newlines/tabs allowed), never a NUL.
  if (b.length && b.every((x) => x === 9 || x === 10 || x === 13 || (x >= 32 && x < 127) || x >= 0xc2)) return "txt";
  return "mp3";
}

/**
 * Artist side: sends a file of the permit to Sia through the gateway, streamed
 * from disk; `onProgress` gets 0..1. Resolves to the file's public link.
 */
/** Upload with three tries: a flaky link must not force the artist to restart the release. */
export async function uploadWithRetry(
  file: Blob | Uint8Array,
  permit: UploadPermit,
  onProgress?: (done: number) => void,
  attempts = 3,
): Promise<string> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await uploadToSia(file, permit, onProgress);
    } catch (e) {
      last = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(tr("err.couldnTSend"));
}

export async function uploadToSia(file: Blob | Uint8Array, permit: UploadPermit, onProgress?: (done: number) => void): Promise<string> {
  const blob = asBlob(file);
  const [{ pieces }, kind] = await Promise.all([fingerprint(file), kindOf(blob)]);
  const headers: Record<string, string> = {
    "X-Kasette-Message": permit.message,
    "X-Kasette-Signature": permit.signature,
    "X-Kasette-PublicKey": permit.publicKey,
    "X-Kasette-Kind": kind,
    "X-Kasette-Pieces": pieces.join(","),
  };
  // The first node that hosts on Sia and accepts. Asked first, without the
  // file: a refusal mid-send would only show as a cut connection.
  let node = "";
  let refusal = tr("err.noKasetteNodeCan");
  for (const candidate of await candidates({ hosting: true })) {
    const check = await fetch(`${candidate}/upload/check`, { method: "POST", headers: { ...headers, "X-Kasette-Size": String(blob.size) } }).catch(() => null);
    if (!check) {
      setAside(candidate);
      continue;
    }
    if (check.ok) {
      node = candidate;
      break;
    }
    refusal = ((await check.json().catch(() => ({}))) as { error?: string }).error ?? tr("err.kasetteNodeError", { a: check.status });
    if (check.status < 500) break;
  }
  if (!node) throw new Error(refusal);
  // XMLHttpRequest rather than fetch: it reports upload progress.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${node}/upload`);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onerror = () => {
      setAside(node);
      reject(new Error(tr("err.uploadInterruptedTheConnection")));
    };
    xhr.onload = () => {
      let j: { url?: string; error?: string } = {};
      try {
        j = JSON.parse(xhr.responseText) as typeof j;
      } catch {
        // Not JSON: the status says enough.
      }
      if (xhr.status >= 200 && xhr.status < 300 && j.url) {
        void mirror(j.url, node, headers, blob.size);
        resolve(j.url);
      } else reject(new Error(j.error ?? `Passerelle : erreur ${xhr.status}`));
    };
    xhr.send(blob);
  });
}

/** Other nodes that keep a copy of each file, so it outlives its first node. */
const COPIES = 2;

/**
 * Asks up to COPIES other hosting nodes to copy a file just stored (phase 16,
 * step 4). They check it against the same signed list and copy it in the
 * background; a node that cannot is simply skipped.
 */
async function mirror(src: string, from: string, headers: Record<string, string>, size: number) {
  const others = (await candidates({ hosting: true })).filter((n) => n !== from).slice(0, COPIES);
  await Promise.allSettled(
    others.map((n) =>
      fetch(`${n}/mirror`, { method: "POST", headers: { ...headers, "Content-Type": "application/json", "X-Kasette-Size": String(size) }, body: JSON.stringify({ src, from }) }),
    ),
  );
}

/**
 * Listener side: the key of one track. Asked unsigned first: a free track is
 * given to anyone, without an account and without opening any wallet window.
 * Only when the nodes refuse (401: the track needs an account) is the request
 * signed with the listener's account.
 */
export async function requestKey(release: string, index: number): Promise<string> {
  try {
    return await keyFromNodes(release, index, null);
  } catch (e) {
    if ((e as Error).message !== NO_SESSION_WALLET) throw e;
  }
  const message = `kasette:key:1:${release}:${index}:${Date.now()}`;
  const signed = await signWithSession(message);
  return keyFromNodes(release, index, { message, ...signed });
}

/** Collects the key (or enough parts of it) from the nodes; `signed` null asks unsigned. */
async function keyFromNodes(release: string, index: number, signed: { message: string; signature: string; publicKey: string } | null): Promise<string> {
  const body = signed ? { release, index, ...signed } : { release, index };
  // Every node at once: one may hold the whole key (older releases, few
  // nodes), or each a part, put back together here. The answer comes as soon
  // as a whole key or enough parts are in: one distant node must not add its
  // latency to every listen.
  const nodes = await candidates();
  return new Promise<string>((resolve, reject) => {
    const parts: string[] = [];
    const errors: (Error & { status?: number })[] = [];
    let left = nodes.length;
    const finish = () => {
      if (left > 0) return;
      // Unsigned and refused: this track needs an account.
      if (!signed && errors.some((e) => e.status === 401)) return reject(new Error(NO_SESSION_WALLET));
      // Not enough: the refusal that matters most (no subscription) first.
      const noPass = errors.find((e) => e.status === 402);
      if (noPass) return reject(noPass);
      // Parts that are there but do not fit: nodes from different deposits, or
      // a node that lost its part, named plainly rather than as a decrypt error.
      if (parts.length > 0) {
        return reject(
          new Error(
            tr("err.theKasetteNodesDidn"),
          ),
        );
      }
      // 404 everywhere: the artist's keys never reached a node.
      if (errors.length > 0 && errors.every((e) => e.status === 404)) {
        return reject(
          new Error(
            tr("err.theArtistHasnT"),
          ),
        );
      }
      reject(errors.find((e) => e.status !== 404) ?? errors[0] ?? new Error(tr("err.notEnoughReachableKasette")));
    };
    for (const node of nodes) {
      postTo<{ key: string }>(node, "/key", body)
        .then(({ key }) => {
          if (!isShare(key)) return resolve(key);
          parts.push(key);
          const whole = combine(parts);
          if (whole) resolve(whole);
        })
        .catch((e) => {
          errors.push(e as Error & { status?: number });
        })
        .finally(() => {
          left--;
          finish();
        });
    }
    if (nodes.length === 0) finish();
  });
}

/**
 * The first artists publish for free: a node credits the artist's wallet with
 * the 0.2 KAS their registration sends to the treasury, plus the fee. The
 * artist still signs the registration; the node only pays.
 * Resolves to the funding transaction's id.
 */
export async function requestPublicationGrant(address: string): Promise<string> {
  let lastError: Error | null = null;
  for (const node of await candidates()) {
    const r = await fetch(`${node}/grant`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address }),
    }).catch(() => null);
    if (!r) continue;
    const body = (await r.json().catch(() => ({}))) as { txId?: string; error?: string };
    if (r.ok && body.txId) return body.txId;
    // 409 / 410 / 429 are final: this account is funded, the launch places are gone, or this connection already got one today.
    if (r.status === 409 || r.status === 410 || r.status === 429) throw new Error(body.error ?? tr("err.creditRefused"));
    lastError = new Error(body.error ?? tr("err.kasetteNodeError", { a: r.status }));
  }
  throw lastError ?? new Error(tr("err.noKasetteNodeCould2"));
}
