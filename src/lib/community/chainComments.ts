/**
 * Public timed comments (roadmap, phase 13), carried by the Kaspa chain:
 * one transaction per comment, signed by the author's wallet.
 *
 * Which comments are shown, checked by anyone reading the chain:
 *   - the author held an active AccessPass (subscribers only, against spam);
 *   - the track's artist has not hidden it (only on their own tracks);
 *   - no report against it was upheld by a validator jury (phase 11).
 */

export type ChainComment = {
  txId: string;
  wallet: string;
  at: number;
  trackId: string;
  text: string;
  /** Seconds into the track. */
  second?: number;
  /** Top-level comment (tx id) this one answers. */
  replyTo?: string;
  /** Pseudonym chosen by the author. */
  name: string;
};

export type Hide = { commentTxId: string; by: string };

export function visibleComments(
  comments: ChainComment[],
  hides: Hide[],
  opts: {
    /** Wallets that own a track (its artist), empty when unknown. */
    ownersOf: (trackId: string) => string[];
    subscriber: (wallet: string) => boolean;
    /** Comments removed by an upheld report. */
    removed: Set<string>;
  },
): ChainComment[] {
  const byId = new Map(comments.map((c) => [c.txId, c]));
  const hidden = new Set(
    hides.filter((h) => {
      const c = byId.get(h.commentTxId);
      // The track's artist, or the author withdrawing their own comment.
      return c && (h.by === c.wallet || opts.ownersOf(c.trackId).includes(h.by));
    }).map((h) => h.commentTxId),
  );
  const shown = comments.filter((c) => !hidden.has(c.txId) && !opts.removed.has(c.txId) && opts.subscriber(c.wallet));
  const ids = new Set(shown.map((c) => c.txId));
  // A reply to a comment that is not shown is not shown either.
  return shown.filter((c) => !c.replyTo || ids.has(c.replyTo)).sort((a, b) => a.at - b.at);
}
