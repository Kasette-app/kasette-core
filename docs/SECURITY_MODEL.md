# Security model

Status: **early, live on mainnet**. Nothing here has been independently audited. This page says what the
code does today, not what we plan. Last reviewed: 2026-11-16.

## Short version

- Your keys stay with you: in the Kastle extension, or encrypted in your own
  browser with the Kasette wallet. Kasette servers never receive recovery words
  or private keys.
- The published site (kasette.app) runs on **Kaspa mainnet**: transactions use
  real KAS and cannot be reversed. Paid subscriptions are announced as
  "coming soon" on the site.
- There is **no Kasette token, no airdrop, no yield**. KCC-20 is **not
  available yet**: the AccessPass is a covenant output, not a KCC-20 token.
  K7 badges are a game: no monetary value, not tokens, not for sale.
- Nothing has had an independent audit, the AccessPass covenant included.

## Modes

The mode is chosen at build time by `NEXT_PUBLIC_KASPA_MODE` and
`NEXT_PUBLIC_KASPA_NETWORK` (`src/lib/kaspa/index.ts`, `scripts/mainnet.mjs`).
The published build writes its network to `/network.txt`.

| Mode | Wallet | Payments | Chain | Used by |
| --- | --- | --- | --- | --- |
| `mock` | simulated, in `localStorage` | simulated | none | local development (default) |
| `testnet` | Kastle or Kasette wallet | test KAS, no value | testnet-10 | testing (`.env.production`) |
| `onchain` + `mainnet` | Kastle or Kasette wallet | real KAS | mainnet | **kasette.app** (`.env.mainnet`) |

`scripts/mainnet.mjs` refuses to build unless the network is mainnet and the
treasury is a `kaspa:` address. Some modules still throw `NOT_IMPLEMENTED`
(grants, refunds, requests, reviews, statements).

## Who holds which key

| Secret | Where it lives | Who can see it |
| --- | --- | --- |
| Kastle wallet key | the Kastle extension | only the user; the site asks Kastle to sign |
| Kasette wallet recovery words (BIP39, 12 words, optional passphrase) | the user's browser, `localStorage`, encrypted with the user's code (PBKDF2 → AES-GCM) | only the user. Once unlocked, the key stays in `sessionStorage` for that tab |
| Optional passkey backup of the Kasette wallet | an encrypted copy on the Kasette nodes, under an id derived from the user's Google/Apple passkey | nobody but the user's device with that passkey can open it |
| Legacy session key (`sessionWallet.ts`, no longer offered) | `localStorage`, holds a tiny balance | only the user; withdrawable to their Kastle address |
| Track encryption keys | created in the artist's browser; split with Shamir secret sharing across the Kasette nodes (any 3 of 4 parts rebuild a key) | each node sees only its own part |
| Node storage secret (`KASETTE_GATEWAY_SECRET` or `gateway/data/secret`) | the node operator's machine | the operator; it encrypts the stored key parts at rest (AES-256-GCM) |
| Sia / renterd password, publishing tokens | environment variables on the operator's machine, git-ignored files | the operator |
| Treasury address (`NEXT_PUBLIC_KASETTE_PAY_ADDRESS`) | public, in the build | everyone: it is an address, not a key |

Everything prefixed `NEXT_PUBLIC_` is shipped in the static site, so it must
never hold a secret. The committed `.env.production` and `.env.mainnet` contain
only public addresses and node URLs.

## What the site and the nodes never see

- recovery words, passphrases or private keys;
- the user's code that unlocks the Kasette wallet;
- a full track key on a single node (when several nodes are configured);
- audio in clear: tracks are encrypted in the artist's browser before upload
  (files start with `KSTE`), and Sia stores only ciphertext.

What they **do** see: public addresses, signed messages, which release and track
a listener asks a key for, IP addresses (as any web server), and public chain data.

## How a node decides

Every request to a node (`gateway/server.mjs`) is a message signed by a Kaspa key
with a timestamp, accepted for 5 minutes.

- **Deposit keys** (`POST /keys`): the signer must be the account that registered
  the release on chain.
- **Get a key** (`POST /key`): the signer must be the Kasette wallet of an account
  that paid a subscription in the last 31 days (read on chain).
- **Upload** (`POST /upload`): only Kasette-encrypted files, signed by the artist.
- **Rescue** (`/rescue`): reserved to the node operator, token checked by fingerprint.

A listener who received a key can keep the decrypted audio: this protects
against casual access, not against a paying subscriber copying a track.

## What the AccessPass covenant does

The covenant is deployed on mainnet and holds each subscriber's small deposit
for the length of the subscription.

Source: `covenants/access_pass.sil` (SilverScript, Kaspa Toccata). Details and
tests: [covenants/README.md](../covenants/README.md).

- The pass is a UTXO locked by the covenant, with state `owner`, `tier`, `expires`.
- **renew**: anyone can pay the treasury to extend a pass; the owner cannot change.
- **close**: after expiry only, the deposit goes back to the owner, fees capped.
- **revoke**: off chain, a list read by the nodes.

Known limit: a covenant cannot prove its own birth. Anyone can create an output
with this script and a fake expiry, so indexers must only accept a pass whose
mint transaction paid the treasury, then follow its `renew` chain.

13 tests run the compiled script in the real Kaspa script engine. Neither the
covenant nor SilverScript has been independently audited.

## Supply chain

- The Kaspa SDK (rusty-kaspa WASM, ISC licence) is vendored in
  `public/vendor/kaspa/` with its licence.
- Runtime npm dependencies are kept few (see `package.json`). CI runs lint,
  typecheck, tests, `npm audit` and a secret scan on every push.

## Reporting

See [SECURITY.md](../SECURITY.md).
