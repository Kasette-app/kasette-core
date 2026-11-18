/**
 * Revenue split arithmetic: whole percentages that always add up to 100.
 * Changing one share rebalances the other unlocked shares in proportion to
 * their current values; locked shares never move.
 */
export type Share = { id: string; percent: number; locked?: boolean };

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Splits `total` into integers proportional to `weights` (largest remainder). Equal parts when all weights are 0. */
export function apportion(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const w = sum(weights) > 0 ? weights : weights.map(() => 1);
  const raw = w.map((x) => (total * x) / sum(w));
  const parts = raw.map(Math.floor);
  let left = total - sum(parts);
  const byRemainder = raw.map((x, i) => [x - parts[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of byRemainder) {
    if (left <= 0) break;
    parts[i]!++;
    left--;
  }
  return parts;
}

/** Highest value a share can take, given the locked ones. */
export function maxFor<T extends Share>(shares: T[], id: string): number {
  return 100 - sum(shares.filter((s) => s.id !== id && s.locked).map((s) => s.percent));
}

/** Whether a share can move at all: it needs at least one other unlocked share to absorb the change. */
export const canAdjust = <T extends Share>(shares: T[], id: string) =>
  shares.some((s) => s.id !== id && !s.locked) && !shares.find((s) => s.id === id)?.locked;

/** Sets one share and rebalances the unlocked others so the total stays 100. */
export function setShare<T extends Share>(shares: T[], id: string, value: number): T[] {
  if (!canAdjust(shares, id)) return shares;
  const max = maxFor(shares, id);
  const v = Math.min(max, Math.max(0, Math.round(value)));
  const free = shares.filter((s) => s.id !== id && !s.locked);
  const parts = apportion(max - v, free.map((s) => s.percent));
  return shares.map((s) => {
    if (s.id === id) return { ...s, percent: v };
    const k = free.indexOf(s);
    return k >= 0 ? { ...s, percent: parts[k]! } : s;
  });
}

/** Removes a share; its percentage goes to the unlocked others (or to all others if every one is locked). */
export function removeShare<T extends Share>(shares: T[], id: string): T[] {
  const removed = shares.find((s) => s.id === id);
  const rest = shares.filter((s) => s.id !== id);
  if (!removed || rest.length === 0) return rest;
  const free = rest.some((s) => !s.locked) ? rest.filter((s) => !s.locked) : rest;
  const parts = apportion(sum(free.map((s) => s.percent)) + removed.percent, free.map((s) => s.percent));
  return rest.map((s) => {
    const k = free.indexOf(s);
    return k >= 0 ? { ...s, percent: parts[k]! } : s;
  });
}
