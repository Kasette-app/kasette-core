/**
 * Validator bond (roadmap, phase 11): to vote, a validator locks a deposit
 * in KAS with the registry. A validator who leaves normally gets it back; one
 * removed by a vote "with confiscation" loses it to the DAO treasury. With a
 * pass, this makes fake or dishonest validators costly.
 *
 * MVP limit: the registry wallet holds the bonds and sends refunds, so it
 * must be trusted for that; a covenant should hold them later (as phase 3
 * does for the pass deposit).
 */

export type BondEvent =
  | { kind: "deposit"; validator: string; sompi: number; txId: string; at: number }
  | { kind: "refund"; validator: string; sompi: number; txId: string; at: number };

export type BondState = {
  validator: string;
  /** Deposited minus refunded, before any confiscation. */
  held: number;
  confiscated: boolean;
  /** What still backs the validator's votes (0 once confiscated). */
  active: number;
};

export function bondStates(events: BondEvent[], confiscatedFrom: Set<string>): Map<string, BondState> {
  const out = new Map<string, BondState>();
  for (const e of events) {
    const s = out.get(e.validator) ?? { validator: e.validator, held: 0, confiscated: false, active: 0 };
    s.held += e.kind === "deposit" ? e.sompi : -e.sompi;
    out.set(e.validator, s);
  }
  for (const v of confiscatedFrom) if (!out.has(v)) out.set(v, { validator: v, held: 0, confiscated: true, active: 0 });
  for (const s of out.values()) {
    s.held = Math.max(0, s.held);
    s.confiscated = confiscatedFrom.has(s.validator);
    s.active = s.confiscated ? 0 : s.held;
  }
  return out;
}

/** Bonds to give back: validators no longer in the list, not confiscated. */
export function refundsDue(states: Map<string, BondState>, validators: string[]): BondState[] {
  return [...states.values()].filter((s) => !validators.includes(s.validator) && !s.confiscated && s.held > 0);
}
