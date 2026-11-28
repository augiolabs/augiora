# Cloudflare is the only platform

Date: 2026-10-31, confirmed 2026-11-18 · Status: accepted

Everything runs on Cloudflare: a Worker serves the player and the API, Workflows run the follow-up agent, D1 holds the
data, R2 the media, Workers AI runs Whisper, and Turnstile guards questions. The budget is about $10 a month for hosting
and $20 for AI, the spec rules out a VPS, and the browser plays scenes, so follow-ups need no server-side video
rendering. Decided in `docs/spec.md` ("Infrastructure and limits"), confirmed as q35 in `docs/handoff-augio-mvp.md`.

## Consequences

- Workers limits shape the code: Workers cannot compile wasm at runtime, so the QuickJS module is bundled
  (`worker/index.ts`); request bodies are capped, so media uploads go file by file.
- Workflows need a registered workers.dev subdomain even with custom domains (`docs/deploying.md`).
- D1 and R2 live in Western Europe, because questions are personal data.
- Local development uses `wrangler dev --local`, where Workers AI is absent; the scripted fakes stand in.
