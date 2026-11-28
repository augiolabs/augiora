# Lint with oxlint and its type-aware rules

Date: 2026-11-28 · Status: accepted

`npm run lint` runs oxlint with oxlint-tsgolint: the correctness rules plus `no-floating-promises`,
`no-misused-promises` and `await-thenable`, all as errors (`.oxlintrc.json`). The repo compiles with TypeScript 7.0, and
tsgolint 7 is built on the same compiler.

`worker/tsconfig.json` and `tests/worker/tsconfig.json` only extend `tsconfig.worker.json`. tsgolint uses the nearest
`tsconfig.json`, and the root one excludes the Worker, so without them Worker files were typed as `any` and an unawaited
D1 call went unreported.

## Alternatives

- ESLint with typescript-eslint: typescript-eslint 8.74 supports TypeScript below 6.1 only.
- Biome 2.6 (lint and format in one tool): its floating-promise rule is still in the nursery group.

## Consequences

- No formatter yet: a repo-wide reformat touches most files, so it comes as its own commit, listed in
  `.git-blame-ignore-revs`.
