# Contributing to the Kasette extract

Thanks for taking the time to look at this repository. It is a **read-only
extract** of Kasette's code, published so that the on-chain and security parts
can be audited. It is **generated** from a private repository by a script that
copies a fixed list of paths — see the [README](README.md) for the snapshot date
and for what is not here.

That has one consequence worth knowing before you write anything:

- **A pull request that changes generated code** (`gateway/`, `src/`, `covenants/`,
  `scripts/`, `docs/`) would be overwritten at the next sync. Open an issue
  instead: if the fix is right, it lands in the private repository and appears
  here at the next sync, with your name if you want it.
- **Documentation fixes are welcome as pull requests**: this README,
  `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `docs/` are
  maintained here.

## Reporting a security problem

**Never in a public issue.** Use the private advisory
(https://github.com/Kasette-app/kasette-core/security/advisories/new) or email
`Kasette.app@proton.me`. [SECURITY.md](SECURITY.md) says what is in scope, what
to include, and what to expect.

## Reporting anything else

Open an issue and pick the template. A useful report says:

- **where**: file and line, or URL;
- **what** the code or the text says today;
- **what it should say**, and how you checked it (a command, a link, an
  on-chain transaction, a screenshot);
- the **snapshot date** from the README, if the finding may already be fixed
  upstream.

Broken releases, wrong credits and removal requests go through the listening
committee (https://kasette.app/comite/#signaler), not this repository.

## What not to send

- Secrets of any kind: private keys, recovery phrases, API tokens, `.env`
  contents. If you think you found one, report it privately instead.
- Someone else's personal data.
- Mass "cleanup" pull requests (reformatting, renaming, dependency bumps) on
  generated code: they cannot be merged here.

## Before you open a pull request

- Run the local check: `node .github/scripts/check-secrets.mjs` (the same rules
  the publisher uses before syncing).
- Keep the change focused: one topic per pull request.
- Describe what you changed and why; link the issue if there is one.

Maintainers review in French or English. There is no SLA on documentation
pull requests; security reports follow the timelines in `SECURITY.md`.
