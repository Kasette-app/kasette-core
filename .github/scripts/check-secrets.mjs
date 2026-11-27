/**
 * Secret and personal-path scan for the public extract.
 *
 * Same rules as the publisher (`scripts/sync-vitrine.mjs` in the private
 * repository, FORBIDDEN): nothing that looks like a key, a token or a personal
 * path may land here. Run locally with `node .github/scripts/check-secrets.mjs`;
 * CI runs it on every push and pull request.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const SKIP = new Set([".git", "node_modules", ".next", "out", "coverage", "dist"]);
const MAX_BYTES = 2_000_000;

const RULES = [
  [/dckr_pat_[A-Za-z0-9_-]{10,}/, "Docker Hub token"],
  [/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/sk-[A-Za-z0-9]{20,}/, "API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key block"],
  [/xprv[A-Za-z0-9]{20,}/, "extended private key"],
  [
    /\b(?:STATICHOST_API_KEY|RENTERD_PASSWORD|BUTTONDOWN_API_KEY|API_KEY|SECRET|TOKEN|PASSWORD)\b\s*=\s*["']?[A-Za-z0-9+/_-]{12,}/,
    "secret in clear",
  ],
  [/C:[\\/]+Users[\\/]+|\/home\/[a-z]+\//i, "personal path"],
];

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

const hits = [];
for await (const file of walk(ROOT)) {
  const relative = path.relative(ROOT, file).replaceAll("\\", "/");
  let buffer;
  try {
    buffer = await readFile(file);
  } catch {
    continue;
  }
  if (buffer.length > MAX_BYTES || buffer.includes(0)) continue;
  const lines = buffer.toString("utf8").split("\n");
  for (const [pattern, label] of RULES) {
    for (let i = 0; i < lines.length; i++) {
      if (pattern.test(lines[i])) hits.push(`${relative}:${i + 1} — ${label}`);
    }
  }
}

if (hits.length) {
  console.error("Refusing: these lines look like a secret or a personal path.");
  for (const hit of hits) console.error(`  - ${hit}`);
  process.exit(1);
}
console.log("No secret or personal path found.");
