/**
 * "Signaler une sortie" (report a release), on chain: a release page links to
 * /comite with the release's payout key, and the form there writes the claim
 * to Kaspa with the visitor's wallet (kaspa.reviews.reportRights).
 *
 * The listening committee is on standby (Nov. 2026): a report still becomes a
 * `kasette:rights:1` transaction, the release's payouts are frozen while it is
 * examined, and the artist can answer; until the committee opens, Kasette's
 * review account decides.
 */

/** The link a release page puts on "Signaler cette sortie". */
export function releaseReportHref(releaseKey: string): string {
  return `/comite/?release=${encodeURIComponent(releaseKey)}#signaler`;
}

/** A release's payout key is `release:<transaction id>`. */
const RELEASE_KEY = /^release:[0-9a-f]{64}$/;

/** The release key /comite reads back from `?release=…`, when it is one. */
export function reportedRelease(search: string): string | undefined {
  const key = (new URLSearchParams(search).get("release") ?? "").trim();
  return RELEASE_KEY.test(key) ? key : undefined;
}
