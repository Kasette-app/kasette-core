"use client";

/**
 * Before a publication is signed, make sure the wallet can pay for it. A
 * registration sends 0,2 KAS to the treasury plus the network fee; the first
 * artists are funded by Kasette, so a short wallet asks a node to credit it
 * (POST /grant) and waits for the transaction to land.
 *
 * Returns false when the wallet still cannot pay — nothing is sent then.
 */
import { requestPublicationGrant } from "@/lib/gateway/client";
import { useSession } from "@/store/sessionStore";
import { toast } from "@/store/toastStore";

const MIN_PUBLISH_KAS = 0.205;

export async function ensurePublicationFunds(): Promise<boolean> {
  const { wallet } = useSession.getState();
  if (!wallet) return false;
  await useSession.getState().refresh().catch(() => undefined);
  if ((useSession.getState().wallet?.balanceKas ?? 0) >= MIN_PUBLISH_KAS) return true;

  const txId = await requestPublicationGrant(wallet.address).catch((e: Error) => {
    toast({
      kind: "error",
      title: "Il manque un peu de KAS",
      body: `${e.message} Le dépôt coûte 0,2 KAS plus les frais — les 100 premiers artistes sont financés par Kasette.`,
      action: { label: "Écrire à Kasette", href: "mailto:Kasette.app@proton.me?subject=Financement%20de%20mon%20compte%20artiste" },
    });
    return null;
  });
  if (!txId) return false;

  toast({ kind: "info", title: "Crédit en cours", body: "Un nœud t'envoie de quoi publier ; on attend la confirmation." });
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    await useSession.getState().refresh().catch(() => undefined);
    if ((useSession.getState().wallet?.balanceKas ?? 0) >= MIN_PUBLISH_KAS) return true;
  }
  toast({ kind: "error", title: "Crédit non confirmé", body: "La transaction n'est pas encore arrivée. Réessaie dans une minute." });
  return false;
}
