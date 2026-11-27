# Pull request

## What

<!-- One or two sentences. Documentation only? Link fix? Wording? -->

## Why

<!-- What is wrong today, and how did you check it? Link the issue if there is one. -->

## Checks

- [ ] This PR only touches files that are **maintained here** (README, SECURITY, CONTRIBUTING, CODE_OF_CONDUCT, `docs/`). Generated code (`gateway/`, `src/`, `covenants/`, `scripts/`) is not edited directly — see CONTRIBUTING.
- [ ] No secret, private key, recovery phrase or personal data is included.
- [ ] Internal links still resolve, and the wording matches the current site.
- [ ] `node .github/scripts/check-secrets.mjs` passes locally.
