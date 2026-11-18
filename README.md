# Kasette — on-chain and security code

[Kasette](https://kasette.app) is an independent music and podcast platform built on **Kaspa**.

This repository is a **read-only extract** of Kasette's code. It holds what you need to check how Kasette uses the Kaspa network and how it protects music and personal data. The rest of the site (interface, design, texts) is not published here.

It is meant to be **read and audited**, not built: some imports point to files that are not part of this extract.

*Version française plus bas.*

## What is here

| Folder | What it shows |
|---|---|
| [`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md) | The security model: what is real, what is not yet, what an attacker could do |
| [`covenants/`](covenants) | The Kaspa covenants (access pass, minter) and their tests |
| [`gateway/`](gateway) | The node software: key custody, signed key requests, message relay and its quotas, anchoring on Kaspa, publication grants |
| [`src/lib/kaspa/`](src/lib/kaspa) | How the site talks to Kaspa: wallet in the browser, signatures, payments, release registration, statements, refunds |
| [`src/lib/crypto/`](src/lib/crypto) | Key splitting between nodes (Shamir) |
| [`src/lib/audio/encryption*`](src/lib/audio) | Track encryption in the artist's browser and decryption for the listener |
| [`src/lib/gateway/`](src/lib/gateway) | The site side of the nodes: key requests, uploads, relay |
| [`src/lib/messages/`](src/lib/messages) | End-to-end encrypted private messages and their backup |
| [`src/lib/access/`](src/lib/access) | Access rules (who can play what) |
| [`src/lib/governance/`](src/lib/governance), [`src/lib/rights/`](src/lib/rights) | On-chain governance, rights claims and reports |
| `src/lib/payouts.ts`, `splits.ts`, `listeningStatement.ts` | How a subscription will be shared between artists |

## Key principles

- **Your keys stay with you.** A Kasette account is a standard Kaspa wallet, created and kept in the browser. Kasette never receives the recovery words.
- **Music is encrypted before upload.** Tracks are encrypted in the artist's browser. Each node holds only part of each key, and a node hands a key part only for a request signed by a Kaspa account.
- **Everything that matters is on Kaspa.** Releases, statements, payouts and governance decisions are public transactions that anyone can check.
- **No ads, no tracking.** No advertising cookie and no audience measurement.

## Current status

Kasette runs on **Kaspa mainnet**. Subscriptions are **under construction**: listening is free for now, and the subscription code is still here, switched off. The software has **not been independently audited**.

## Reporting a vulnerability

Please read [SECURITY.md](SECURITY.md). Do not open a public issue for a security problem.

## License

GNU Affero General Public License v3.0, see [LICENSE](LICENSE).

---

## En français

Ce dépôt est un **extrait en lecture seule** du code de [Kasette](https://kasette.app). Il contient de quoi vérifier comment Kasette utilise le réseau Kaspa et comment il protège la musique et les données. L'interface du site, son design et ses textes ne sont pas publiés ici.

- **Tes clés restent chez toi :** le compte est un portefeuille Kaspa créé dans ton navigateur, et Kasette ne reçoit jamais tes mots de secours.
- **La musique est chiffrée avant l'envoi :** chaque nœud ne garde qu'une part de chaque clé, et ne la remet que sur une demande signée.
- **Tout ce qui compte est sur Kaspa :** les sorties, les relevés, les versements et la gouvernance sont des transactions publiques.

Pour signaler une faille, lis [SECURITY.md](SECURITY.md).
