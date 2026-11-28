# Agent guide

Augiora plays narrated, drawn explainers ("augios") and answers a reader's question with a newly generated part. Product
rules live in `docs/spec.md`, architecture decisions in `docs/adr/`, deploys in `docs/deploying.md`.

## Verify

- Node 22 (`.nvmrc`). `npm run check` must pass before you push; `npm run format` fixes what its format check reports.
- `npx playwright test` runs the player and Worker end to end with fakes; it starts its own servers.
- A lint rule turned off goes in `.oxlintrc.json` with its reason; an inline `oxlint-disable` carries `-- <reason>`.

## Where code runs

- `src/agent`, `src/scene` and `src/tts` also run inside the Cloudflare Worker: Web APIs only, no `node:` imports.
- `content/` holds only the `stand-in` fixture. Real augios live outside the repo (`AUGIO_CONTENT_DIR`).
  `tests/fixtures/valencia-sightseeing` is the media test fixture.

## Rules that protect readers and creators

- Every query on creator data filters by `creator_id` (`docs/adr/0005-one-platform-many-augios.md`).
- The reader's question and every tool result (creator material, web results) reach the model wrapped by `dataBlock()`
  in `src/agent/loop.ts`; the system prompt stays fixed. `tests/agent/injection.test.ts` guards this.
- Generated code runs only in the QuickJS sandbox, and scenes name media by library name, never by URL
  (`docs/adr/0003-generated-code-only-in-server-sandbox.md`).
- New user-visible text that names the product goes into `GLOSSARY.md`.

## Deploys, migrations and secrets

- Deploys happen only through GitHub Actions (`.github/workflows/`), never from a laptop. See `docs/deploying.md`. Keep
  that doc in step with any change to `wrangler.jsonc`, the workflows, the npm scripts, `migrations/` or `worker/env.ts`;
  a Stop hook reminds you.
- **Migrations: expand, then contract.** A migration runs before the new code deploys, so it must work with the code that
  is live now. Add columns and tables in one PR; drop or rename them in a later PR.
- Secrets never go into `wrangler.jsonc`, git or chat. They live in the GitHub environments `preview` and `production`.
  Local keys live in `.dev.vars`, `.env.augio` and `.env.cloudflare`: never read or print them.
- Tests and local runs use scripted fakes; `worker/local.env` holds no secrets.

## Decisions

- Prod/preview decisions are numbered q1-q51 in the ledger. Cite those ids in PR bodies.
- A hard-to-reverse choice with real alternatives gets a record in `docs/adr/` (rules in its `README.md`).
