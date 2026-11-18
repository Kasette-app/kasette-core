/**
 * Draw (roadmap, phase 11): each review is decided by a jury of validators
 * drawn at random, not by the whole list, so a group cannot pick the cases
 * it decides and the work rotates. The draw is public and repeatable: anyone
 * recomputes it from the request's transaction id and the hash of the block
 * that accepted it, which the artist cannot choose in advance.
 */
import type { Council } from "./quorum";

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The `size` validators with the smallest SHA-256(seed + address). */
export async function drawPanel(seed: string, validators: string[], size: number): Promise<string[]> {
  if (validators.length <= size) return [...validators];
  const scored = await Promise.all(
    validators.map(async (v) => [v, hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${seed}:${v}`)))] as const),
  );
  return scored
    .sort((a, b) => (a[1] < b[1] ? -1 : 1))
    .slice(0, size)
    .map(([v]) => v);
}

/** The jury as a council: k is the list's k, capped by the jury size, or a strict majority of the jury. */
export function panelCouncil(panel: string[], fixedQuorum?: number): Council {
  return { validators: panel, quorum: Math.min(fixedQuorum ?? Math.floor(panel.length / 2) + 1, panel.length) };
}
