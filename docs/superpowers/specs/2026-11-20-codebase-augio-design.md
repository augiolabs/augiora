# An augio about the codebase (design)

2026-11-20. Short design for one augio that teaches its owner the architecture and infrastructure of this repository. Not yet approved.

## Intent

The owner directed the build through an AI and knows the product idea, but has not read the code. After listening they should be able to say what each part of the system is, where it lives in the repo and in Cloudflare, and how a request moves through it. The augio shows the real code as evidence; it does not retell the idea.

## Goals

- Explain the architecture (which modules exist, who owns which path, how a follow-up and a publish flow) and the infrastructure (which Cloudflare resources and external providers, per environment, how it deploys, what limits and spend caps exist).
- Every line of code on screen is a real line of the repo, shown with its `file:line`, so the owner can open the file next to the audio.
- The code is pinned to a commit (`0c9e445` today) and the first part says so, so staleness is visible.
- Success check, three questions the owner can answer afterwards: what does each of the five bindings (`DB`, `AUDIO`, `AI`, `WORKFLOW`, `ASSETS`) hold and who writes to it; in which file is each of the five daily limits checked and in what order; what happens to a question when the model call fails halfway.

## Non-goals and anti-goals

- Not a tour of every file. About 45% of the lines in the key files fit the 40-column board; the rest are not shown, never rewritten or shortened.
- Not the product idea, the look, or the narration style.
- A failure would be a pleasant overview that leaves the owner unable to find the code.

## Approaches considered

| | What | Trades off |
|---|---|---|
| A | Follow one question through the files, one file per part | Teaches how code runs; leaves out publishing, tokens, deployment and the scripts |
| B | One part per folder, a catalogue | Covers everything; the owner learns where, not how, and shows no code |
| C | A, then more augios for other paths | More cost and drafts |
| **Chosen** | Architecture and infrastructure first, with the follow-up and the publish traced as two of its parts | Covers both of what the owner asked for; ten parts, about 8 minutes |

## The shape (ten parts, 30-60 s each)

1. **One Worker, three stores.** `worker/index.ts` (13 lines), the Cloudflare boxes and the five bindings. Opens with "as of commit 0c9e445".
2. **The front door.** `worker/router.ts`: who owns `/api/creator/`, `/api/a/`, `/m/`, the legacy `/api/*`, and what falls through to the assets.
3. **The player is a static site.** `wrangler.jsonc` assets and `run_worker_first`, the Vite build into `dist/`, `src/player`, `src/render`, `src/scene`.
4. **Data: D1 and R2.** The tables of `migrations/0002_creators_augios.sql` and the R2 key layout, and which code writes each.
5. **A question arrives.** `worker/augio-api.ts` ask: session, providers, body, Turnstile, the five-scope limits in `worker/limits.ts`.
6. **The Workflow.** `worker/workflow.ts` (a step per model and tool call, retries) and `worker/pipeline.ts` `processQuestion`; the agent loop in `src/agent/loop.ts` and its caps.
7. **Voice and timing.** `src/tts/gemini.ts`, Whisper timing through the `AI` binding, `publishAugio` writing audio to R2 and the part to D1, the player's poll.
8. **Publishing.** `scripts/publish.ts` to `worker/creator-api.ts` and `worker/publish-compile.ts`: tokens in `worker/auth.ts` and `worker/token.ts`, versions, the SHA-256 check, `feed.json`.
9. **Environments and deploy.** The local, `env.dev` and `env.prod` blocks, custom domains, secrets versus vars, `npm run deploy:dev`, `migrate:dev`, rollback.
10. **Guardrails and cost.** The five daily limits per environment, `AGU_MAX_RUN_USD`, the prepaid provider caps, and the cost per follow-up from `docs/cost-and-scale.md`.

## Constraints

- Format and checks of the existing draft skill: narration per `docs/narration-style.md`; 30-60 s a part; `npm run thread:check` verifies that every number, term and code line on screen is in `source.md`.
- `content/codebase-tour/source.md` is generated from the repo: verbatim excerpts, each with its file and line numbers, plus the pinned commit. The thread retells that file only.
- The owner reviews the text and the frames before anything is voiced. Voice is Gemini `Sulafat`, English, about $0.11 for 8 minutes before 2026-12-31 and double after; the build is local with the silent voice until then.
- Nothing is published to `agu-dev.fuszti.com` without a separate go: a published augio is reachable by anyone with its link.

## Left to the builder (my calls, not agreed)

- Which lines of each file are shown, part titles, the colour use, and whether a box diagram or a code board opens each part.
- Slug `codebase-tour`, handle `fuszti`, English.
- Optional: upload the traced source files as the augio's notes so the owner can ask questions by voice (about $0.03 each). Decided after the first listen.
