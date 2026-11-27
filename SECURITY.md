# Security policy

Kasette is **early software running on Kaspa mainnet** with real KAS. It has
not had an independent audit. Please read [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md)
to see what is real and what is not before you report.

There is no token, no airdrop and no yield attached to Kasette. KCC-20 support
is **not available yet**. Anyone who tells you otherwise is not us.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

- Preferred: a private report on GitHub
  (https://github.com/Kasette-app/kasette-core/security/advisories/new).
- Or email: **Kasette.app@proton.me** (subject: "Security").
  The same address is published in
  [`/.well-known/security.txt`](https://kasette.app/.well-known/security.txt).
- Include: what you found, how to reproduce it, the commit or URL you tested,
  and what an attacker could do with it.
- You can write in English or French.

What to expect:

- an acknowledgement within **3 days**;
- a first assessment within **10 days**;
- a fix or a mitigation plan as soon as we can; we will tell you when it ships;
- credit in the note that announces the fix if you want it (or anonymity if you prefer).

This repository is a **snapshot** synced from the private repository (the date
is in the [README](README.md)). When you report, quote the snapshot date or the
commit you tested, so we can tell whether the issue is already fixed upstream.

We ask you to give us a reasonable time to fix the issue before disclosing it
publicly (we suggest 90 days, less if it is already exploited).

## Scope

In scope:

- **this repository**, i.e. the published extract: the key gateway (`gateway/`),
  the Kaspa and security libraries (`src/lib/`, `src/config/constants.ts`,
  `src/types/`) and the AccessPass covenant (`covenants/`);
- the site published at https://kasette.app and the Kasette nodes it lists.

The ready-made **node package** (installers, Docker image, `node/`, `deploy/`)
is distributed separately to hosts and is **not** part of this repository.
Issues in it are still welcome through the same channels: tell us the package
version shown by the installer, or the node name.

Especially interesting: anything that could expose a user's recovery words or
private key, let someone obtain a track key without an active pass, forge a
signed request accepted by a node, take or block an AccessPass, or move funds
held by the covenant.

Out of scope: denial of service by volume, social engineering, issues in Kastle,
the Kaspa SDK or third-party services themselves (please report those upstream),
and findings that only affect the mock mode.

## Safe harbour

Good-faith research that respects this policy, uses only your own funds or testnet funds, does not
access other people's data and does not degrade the service for others will not
lead to any complaint from us.

## No bug bounty yet

Kasette has no paid bounty programme today. We will say so here if that changes.
