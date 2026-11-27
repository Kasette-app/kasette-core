/**
 * Messages from artists to their fans: an artist posts a short message on
 * chain (self-send, only the network fee is spent, like comments):
 *   kasette:news:1:{"x": text, "n": artist name}
 * Readers look in the history of the accounts that registered releases.
 * Hi-Fi subscribers and above read them as soon as they're posted; others
 * two days later (EARLY_MS).
 */
import { DAY_MS } from "@/config/constants";
import { fullTransactions } from "./chain";
import { postPayload } from "./comments";
import { listReleases } from "./releases";
import { tr } from "@/lib/i18n";

const PREFIX = "kasette:news:1:";
/** Head start of Hi-Fi subscribers and above. */
export const EARLY_MS = 2 * DAY_MS;

export type ArtistNews = { txId: string; artist: string; name: string; text: string; about?: string; at: number };

type ApiTx = {
  transaction_id: string;
  payload?: string | null;
  is_accepted?: boolean | null;
  accepting_block_time?: number | null;
  block_time?: number | null;
  inputs?: { previous_outpoint_address?: string | null }[] | null;
};
function text(hex: string | null | undefined): string | null {
  if (!hex || hex.length % 2) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)));
  } catch {
    return null;
  }
}

/** An artist writes to their fans (Kastle, or the built-in wallet, signs). */
export function postNews(message: string, name: string, about?: string): Promise<string> {
  const x = message.trim().slice(0, 500);
  if (!x) throw new Error(tr("err.writeYourMessageFirst"));
  const a = about?.trim().slice(0, 80);
  return postPayload(PREFIX + JSON.stringify({ x, n: name.trim().slice(0, 60), ...(a && { a }) }));
}

/** Every artist message, newest first. */
export async function listNews(): Promise<ArtistNews[]> {
  const artists = [...new Set((await listReleases()).map((r) => r.from))];
  const all = await Promise.all(
    artists.map(async (artist) => {
      const txs = await fullTransactions<ApiTx>(artist).catch(() => [] as ApiTx[]);
      return txs.flatMap((tx) => {
        const t = text(tx.payload);
        if (!tx.is_accepted || !t?.startsWith(PREFIX) || tx.inputs?.[0]?.previous_outpoint_address !== artist) return [];
        try {
          const j = JSON.parse(t.slice(PREFIX.length)) as { x?: string; n?: string; a?: string };
          if (!j.x) return [];
          return [
            {
              txId: tx.transaction_id,
              artist,
              name: j.n || tr("err.anArtist"),
              text: j.x.slice(0, 500),
              ...(typeof j.a === "string" && j.a && { about: j.a.slice(0, 80) }),
              at: tx.accepting_block_time ?? tx.block_time ?? 0,
            },
          ];
        } catch {
          return [];
        }
      });
    }),
  );
  return all.flat().sort((a, b) => b.at - a.at);
}
