import { tr } from "@/lib/i18n";
/**
 * Proof that the person importing a release controls the artist (roadmap,
 * phase 6b), checked before an imported release can be published.
 *
 *   domain  - the artist adds a DNS TXT record `_kasette.<domain>` holding a
 *             code tied to their wallet and the release, on a domain that
 *             MusicBrainz lists as the artist's official site. Checked from
 *             the browser through DNS over HTTPS (Cloudflare, CORS open).
 *   profile - no official site: the code goes in the bio of a profile the
 *             artist controls (X, SoundCloud, Bandcamp…). A browser cannot
 *             read those pages (CORS), so the release waits for a manual
 *             check by Kasette.
 *
 * Limits: MusicBrainz is open to edits, so a forged "official homepage" is
 * possible until its editors catch it; the manual review and takedowns stay
 * the backstop. A distributor delivery (DDEX) remains the strongest proof.
 */

const DOH = "https://cloudflare-dns.com/dns-query";

export type Ownership =
  | { method: "domain"; domain: string; code: string; verifiedAt: number }
  | {
      method: "profile";
      profileUrl: string;
      code: string;
      requestedAt: number;
      /** Review request sent on chain (testnet), and Kasette's answer once read back. */
      reviewTxId?: string;
      decision?: { approved: boolean; reason?: string; txId: string; at: number };
    };

/** Code the artist publishes: tied to the wallet that will receive the revenue and to the release. */
export async function ownershipCode(wallet: string, releaseKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`kasette-ownership:${wallet}:${releaseKey}`));
  return `kasette-verification=${[...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const txtRecordName = (domain: string) => `_kasette.${domain}`;

/** Whether `_kasette.<domain>` holds `code` (DNS over HTTPS). */
export async function checkDomainCode(domain: string, code: string): Promise<boolean> {
  const res = await fetch(`${DOH}?name=${encodeURIComponent(txtRecordName(domain))}&type=TXT`, {
    headers: { accept: "application/dns-json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(tr("err.dnsLookupFailed", { a: res.status }));
  const json = (await res.json()) as { Answer?: { type: number; data: string }[] };
  // TXT data comes quoted, possibly split in several strings.
  return (json.Answer ?? []).some((a) => a.type === 16 && a.data.replace(/"\s*"/g, "").replace(/"/g, "").trim() === code);
}

/** A profile URL the artist can put a code in. */
export function isProfileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.pathname.length > 1;
  } catch {
    return false;
  }
}

export type Conflict = { isrc?: string; upc?: string; release: string };

/**
 * ISRCs or barcode already used by another release known here. Kasette's
 * shared catalogue index will make this global; today it covers this
 * browser's releases.
 */
export function findConflicts(
  candidate: { id?: string; upc?: string; isrcs: string[] },
  others: { id: string; title: string; upc?: string; isrcs: string[] }[],
): Conflict[] {
  const out: Conflict[] = [];
  for (const o of others) {
    if (o.id === candidate.id) continue;
    if (candidate.upc && o.upc === candidate.upc) out.push({ upc: o.upc, release: o.title });
    for (const isrc of candidate.isrcs) if (o.isrcs.includes(isrc)) out.push({ isrc, release: o.title });
  }
  return out;
}
