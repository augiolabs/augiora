# Agent guide

Augiora plays narrated, drawn explainers ("augios") and answers a reader's question with a newly generated part. Product
rules live in `docs/spec.md` and architecture decisions in `docs/adr/`.

## Verify

- `npm run check` must pass before work counts as done.
- `npx playwright test` runs the player and Worker end to end with fakes; it starts its own servers.
- A lint rule turned off goes in `.oxlintrc.json` with its reason; an inline `oxlint-disable` carries `-- <reason>`.

## Where code runs

- `src/agent`, `src/scene` and `src/tts` also run inside the Cloudflare Worker: Web APIs only, no `node:` imports.

## Rules that protect readers and creators

- Every query on creator data filters by `creator_id` (`docs/adr/0005-one-platform-many-augios.md`).
- The reader's question and every tool result (creator material, web results) reach the model wrapped by `dataBlock()`
  in `src/agent/loop.ts`; the system prompt stays fixed. `tests/agent/injection.test.ts` guards this.
- Generated code runs only in the QuickJS sandbox, and scenes name media by library name, never by URL
  (`docs/adr/0003-generated-code-only-in-server-sandbox.md`).
- New user-visible text that names the product goes into `GLOSSARY.md`.

## Secrets and remote state

- Tests and local runs use scripted fakes; `worker/local.env` holds no secrets.
- Real keys live in `.dev.vars`, `.env.augio` and `.env.cloudflare`: never read or print them.
- Deploys, remote migrations, `wrangler secret` and `npm run publish` against dev or prod run only when the owner asks.

## Decisions

A hard-to-reverse choice with real alternatives gets a record in `docs/adr/` (rules in its `README.md`).
