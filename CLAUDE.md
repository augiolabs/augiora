# Augiora

- Node 22 (`.nvmrc`). Run `npm run typecheck` and `npm test` before you push.
- Deploys happen only through GitHub Actions (`.github/workflows/`), never from a laptop. See `docs/deploying.md`. Keep that doc in step with any change to `wrangler.jsonc`, the workflows, the npm scripts, `migrations/` or `worker/env.ts`; a Stop hook reminds you.
- **Migrations: expand, then contract.** A migration runs before the new code deploys, so it must work with the code that is live now. Add columns and tables in one PR; drop or rename them in a later PR.
- Secrets never go into `wrangler.jsonc`, git or chat. They live in the GitHub environments `preview` and `production`.
- `content/` holds only the `stand-in` fixture. Real augios live outside the repo (`AUGIO_CONTENT_DIR`). `tests/fixtures/valencia-sightseeing` is the media test fixture.
- Prod/preview decisions are numbered q1-q51 in the ledger. Cite those ids in PR bodies.
