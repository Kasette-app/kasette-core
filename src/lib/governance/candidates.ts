/**
 * Candidacies to the listening committee: a subscriber raises their hand
 * instead of waiting for a member to name them.
 *
 *   apply    - `kasette:candidate:1:<note>` sent to the registry (a short
 *              introduction, up to NOTE_MAX characters).
 *   withdraw - `kasette:candidate:1:-`.
 *
 * A candidacy changes nothing by itself: members back it with the usual
 * entry vote (`kasette:member:1:+:<address>`). It stops showing once the
 * candidate is a member, or after they withdraw.
 */
export const CANDIDATE = "kasette:candidate:1:";
export const NOTE_MAX = 280;

export type CandidateEvent = { address: string; note: string | null; txId: string; at: number };
export type Candidate = { address: string; note: string; txId: string; at: number };

/** Payload text of a candidacy (null `note` withdraws it). */
export const encodeCandidacy = (note: string | null) => CANDIDATE + (note === null ? "-" : note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX));

/** Reads a candidacy payload: the note, null for a withdrawal, undefined if it is not one. */
export function decodeCandidacy(text: string): string | null | undefined {
  if (!text.startsWith(CANDIDATE)) return undefined;
  const rest = text.slice(CANDIDATE.length);
  return rest === "-" ? null : rest.slice(0, NOTE_MAX);
}

/** Open candidacies: each address's latest event, if it applies and is not a member yet. */
export function openCandidates(events: CandidateEvent[], members: string[]): Candidate[] {
  const latest = new Map<string, CandidateEvent>();
  for (const e of [...events].sort((a, b) => a.at - b.at)) latest.set(e.address, e);
  return [...latest.values()]
    .filter((e): e is CandidateEvent & { note: string } => e.note !== null && !members.includes(e.address))
    .sort((a, b) => a.at - b.at)
    .map(({ address, note, txId, at }) => ({ address, note, txId, at }));
}
