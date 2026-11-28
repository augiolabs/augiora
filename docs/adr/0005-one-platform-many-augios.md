# One deployment hosts many augios, scoped by creator

Date: 2026-11-20 · Status: accepted

One deployment serves every augio at `/<handle>/<slug>`. Creators publish at runtime with an API token into D1 and R2,
with no redeploy, and one player build plays every augio. Every creator table and every creator query filters by
`creator_id` (`migrations/0002_creators_augios.sql`), so human login can be added later without a data migration.
Readers stay anonymous: follow-ups are private to a browser session with a signed token (`worker/session.ts`). Decided as
approach A in `docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md`.

## Alternatives

- One deployment per augio or creator: creators would need Cloudflare access, it cannot hold tokens or balances, and
  every augio would be a deploy.
- Creators host static files and the platform only answers follow-ups: it breaks the hosted page, same-origin canvas
  media and the one-Google-project voice rule (0004).

## Consequences

- An upload is a trust boundary: the platform validates everything a creator sends (0003).
- The login provider is still open (q29 in `docs/handoff-augio-mvp.md`).
