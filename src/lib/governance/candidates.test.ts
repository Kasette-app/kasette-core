import { describe, expect, it } from "vitest";
import { NOTE_MAX, decodeCandidacy, encodeCandidacy, openCandidates } from "./candidates";

const ev = (address: string, note: string | null, at: number) => ({ address, note, txId: `${address}-${at}`, at });

describe("candidacies", () => {
  it("encodes and decodes a note, a withdrawal, and nothing else", () => {
    expect(decodeCandidacy(encodeCandidacy("  Abonné   depuis le début "))).toBe("Abonné depuis le début");
    expect(decodeCandidacy(encodeCandidacy(null))).toBeNull();
    expect(decodeCandidacy("kasette:member:1:+:x")).toBeUndefined();
    expect(decodeCandidacy(encodeCandidacy("x".repeat(500)))!.length).toBe(NOTE_MAX);
  });

  it("keeps each address's latest candidacy, without members or withdrawals", () => {
    const open = openCandidates(
      [ev("a", "premier mot", 1), ev("a", "mot corrigé", 2), ev("b", "bonjour", 3), ev("b", null, 4), ev("c", "déjà membre", 5), ev("d", null, 6), ev("d", "je reviens", 7)],
      ["c"],
    );
    expect(open.map((c) => [c.address, c.note])).toEqual([
      ["a", "mot corrigé"],
      ["d", "je reviens"],
    ]);
  });
});
