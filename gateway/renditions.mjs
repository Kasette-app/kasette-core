/**
 * Video podcasts in several qualities, as on YouTube: the host sends one
 * video; afterwards the gateway makes lighter versions with ffmpeg (1080p,
 * 720p, 480p, 360p, only those below the original), stores them on Sia next
 * to it, and lists them at GET /renditions?src=<link of the original>.
 *
 * One video at a time, in the background; the list fills as each version is
 * ready. Without ffmpeg (FFMPEG / FFPROBE or on the PATH), nothing is made
 * and the video plays in its original quality only.
 */
import { spawn } from "node:child_process";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";

/** Heights offered, the YouTube ladder from 1080p down; 360p for weak mobile connections. */
export const LADDER = [1080, 720, 480, 360];

/**
 * ffmpeg / ffprobe: from the environment, else where winget installs them
 * (its links, or the package folder: a gateway started before the install
 * does not see the new PATH), else the PATH.
 */
function tool(name, envName) {
  if (process.env[envName]) return process.env[envName];
  const winget = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Microsoft", "WinGet");
  const link = join(winget, "Links", `${name}.exe`);
  if (existsSync(link)) return link;
  try {
    for (const pkg of readdirSync(join(winget, "Packages")).filter((d) => d.startsWith("Gyan.FFmpeg"))) {
      for (const build of readdirSync(join(winget, "Packages", pkg))) {
        const exe = join(winget, "Packages", pkg, build, "bin", `${name}.exe`);
        if (existsSync(exe)) return exe;
      }
    }
  } catch {
    // No winget folder: the PATH, below.
  }
  return name;
}
const FFMPEG = tool("ffmpeg", "FFMPEG");
const FFPROBE = tool("ffprobe", "FFPROBE");

const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").at(-1) || `${cmd} : code ${code}`))));
  });

/**
 * `files`: the node keeps its files on its own disk (no Sia); versions are
 * then written there too.
 */
export function createRenditions({ dataDir, relayBase, siaPublic, bucket, renterd, renterdAuth, files = null }) {
  const onDisk = (path) => join(files, bucket, ...path.split("/"));
  const file = join(dataDir, "renditions.json");
  const tmp = join(dataDir, "tmp");
  mkdirSync(tmp, { recursive: true });
  /** path of the original in the bucket → { height, items: { [h]: url }, pending: [h], error? } */
  const db = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const save = () => writeFileSync(file, JSON.stringify(db, null, 1));
  const queue = [];
  let busy = false;
  /** The video being worked on, if any. */
  let current = null;

  /** Stores a local file under `path`: on this node's disk, or on Sia (streamed). */
  const put = (path, local) =>
    files
      ? (mkdirSync(dirname(onDisk(path)), { recursive: true }), Promise.resolve(copyFileSync(local, onDisk(path))))
      : new Promise((resolve, reject) => {
      const target = new URL(`${renterd}/api/worker/object/${path}?bucket=${encodeURIComponent(bucket)}`);
      const out = httpRequest(target, { method: "PUT", headers: { Authorization: renterdAuth(), "Content-Length": statSync(local).size } }, (r) => {
        r.resume();
        r.on("end", () => (r.statusCode >= 200 && r.statusCode < 300 ? resolve() : reject(new Error(`renterd ${r.statusCode}`))));
      });
      out.on("error", reject);
      createReadStream(local).pipe(out);
    });

  async function work(path) {
    const entry = db[path];
    // Read through the gateway's own relay: proper byte ranges, blocks kept in memory.
    const input = `${relayBase}/media/${bucket}/${path}`;
    try {
      const height = Number((await run(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=height", "-of", "csv=p=0", input])).trim());
      entry.height = height;
      entry.pending = LADDER.filter((h) => h < height);
      save();
      for (const h of [...entry.pending]) {
        const local = join(tmp, `${path.replace(/[\\/]/g, "_")}.${h}p.mp4`);
        // H.264 + AAC, index at the start (playable while it downloads), quality-capped bitrate.
        await run(FFMPEG, [
          "-y", "-v", "error", "-i", input,
          "-vf", `scale=-2:${h}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
          "-maxrate", `${Math.round(h * 4.5)}k`, "-bufsize", `${Math.round(h * 9)}k`,
          "-c:a", "aac", "-b:a", h >= 720 ? "128k" : "96k", "-movflags", "+faststart", local,
        ]);
        const target = path.replace(/\.mp4$/, `.${h}p.mp4`);
        await put(target, local);
        unlinkSync(local);
        entry.items[h] = `${siaPublic}/${bucket}/${target}`;
        entry.pending = entry.pending.filter((x) => x !== h);
        save();
        console.log(`Qualité ${h}p prête : ${path}`);
      }
    } catch (e) {
      entry.error = String(e.message ?? e).slice(0, 300);
      entry.pending = [];
      save();
      console.error(`Qualités vidéo impossibles pour ${path} : ${entry.error}`);
    }
  }

  /** Copies a file another node made into renterd at `path` (streamed). */
  async function copy(url, path) {
    const from = await fetch(url);
    const size = Number(from.headers.get("content-length"));
    if (!from.ok || !from.body || !size) throw new Error(`source ${from.status}`);
    if (files) {
      mkdirSync(dirname(onDisk(path)), { recursive: true });
      await pipeline(Readable.fromWeb(from.body), createWriteStream(`${onDisk(path)}.part`));
      renameSync(`${onDisk(path)}.part`, onDisk(path));
      return;
    }
    await new Promise((resolve, reject) => {
      const target = new URL(`${renterd}/api/worker/object/${path}?bucket=${encodeURIComponent(bucket)}`);
      const out = httpRequest(target, { method: "PUT", headers: { Authorization: renterdAuth(), "Content-Length": size } }, (r) => {
        r.resume();
        r.on("end", () => (r.statusCode >= 200 && r.statusCode < 300 ? resolve() : reject(new Error(`renterd ${r.statusCode}`))));
      });
      out.on("error", reject);
      Readable.fromWeb(from.body).pipe(out);
    });
  }

  /**
   * A copy of a video (phase 16, step 6): its versions are made once, by the
   * node that received it, then copied here, rather than made again on every
   * node. Asked every 2 minutes for up to 2 days; made here if that fails.
   */
  async function adopt(path, node, src) {
    const entry = db[path];
    const until = Date.now() + 2 * 86_400_000;
    while (Date.now() < until) {
      const r = await fetch(`${node}/renditions?src=${encodeURIComponent(src)}`).then((x) => (x.ok ? x.json() : null), () => null);
      if (r && !r.pending && !r.error && r.height) {
        try {
          entry.height = r.height;
          for (const q of r.qualities) {
            const target = path.replace(/\.mp4$/, `.${q.height}p.mp4`);
            await copy(q.url, target);
            entry.items[q.height] = `${siaPublic}/${bucket}/${target}`;
            save();
          }
          console.log(`Qualités copiées depuis ${node} : ${path}`);
          return;
        } catch (e) {
          console.error(`Copie des qualités impossible (${path}) : ${e.message ?? e}`);
          break;
        }
      }
      if (r?.error) break;
      await new Promise((ok) => setTimeout(ok, 2 * 60_000));
    }
    delete entry.from;
    entry.height = undefined;
    save();
    queue.push(path);
    void next();
  }

  async function next() {
    if (busy) return;
    const path = queue.shift();
    if (!path) return;
    busy = true;
    current = path;
    await work(path);
    current = null;
    busy = false;
    void next();
  }

  return {
    /** A video was stored at `path` in the bucket: make its lighter versions. */
    enqueue(path) {
      if (db[path]?.height || queue.includes(path)) return;
      db[path] = { items: {}, pending: [] };
      save();
      queue.push(path);
      void next();
    },
    /** A copy of another node's video: take its versions from there (see adopt). */
    adoptFrom(path, node, src) {
      if (db[path]?.height) return;
      db[path] = { items: {}, pending: [], from: node };
      save();
      void adopt(path, node, src);
    },
    /** The versions of the video at `src` (its public link). */
    list(src) {
      const prefix = `${siaPublic}/${bucket}/`;
      const path = typeof src === "string" && src.startsWith(prefix) ? src.slice(prefix.length) : null;
      if (!path) return { qualities: [], pending: false };
      // A video sent before this existed: its versions are made the first time it is
      // opened. One that failed (storage unreachable, say) is tried again then.
      // (An entry left unfinished by a stopped gateway counts as failed too.)
      const stale = !db[path] || (!db[path].height && current !== path && !db[path].from);
      if (stale && !queue.includes(path) && path.endsWith(".mp4") && !/\.\d+p\.mp4$/.test(path)) this.enqueue(path);
      const e = db[path];
      if (!e) return { qualities: [], pending: false };
      return {
        height: e.height ?? null,
        qualities: Object.entries(e.items)
          .map(([h, url]) => ({ height: Number(h), url }))
          .sort((a, b) => b.height - a.height),
        pending: e.pending.length > 0 || (!e.height && !e.error) || Boolean(e.from && !e.height),
        ...(e.error && { error: e.error }),
      };
    },
  };
}
