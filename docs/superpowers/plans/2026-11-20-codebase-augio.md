# Codebase augio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `content/codebase-tour/`, a ten-part augio that teaches the owner this repo's architecture and infrastructure with real code on screen, as a local silent-voice build ready for review.

**Architecture:** A small generator turns a manifest of repo line ranges plus hand-written prose into `source.md` (verbatim excerpts, each with `file:from-to`, pinned to the HEAD commit, refusing files that differ from HEAD). The thread is drafted from `source.md` only, so `npm run thread:check` proves every code line, number and term on screen is in it.

**Tech Stack:** TypeScript scripts run with `node scripts/run-ts.mjs`, vitest, the existing thread, check and frame-sheet scripts.

**Spec:** `docs/superpowers/specs/2026-11-20-codebase-augio-design.md`

## Global Constraints

- 30-60 s per part (`PART_SECONDS`), 470-930 spoken characters at 15.5 chars/s, at most 1200 raw characters; at least 2 scenes per part; at most 40 elements per part.
- Canvas 1080x1920, safe area x 60-1020, y 60-1560; text size >= 36; code at most 40 columns per line, `CODE_LINE_HEIGHT` 44 px.
- `docs/narration-style.md`: no hype words, at most one `!` per part, soft tags only from its list.
- Every number, named term and code line the viewer hears or reads is in `source.md` (`brief.md` only for framing lines).
- A code line on screen is a real line of a repo file that is clean at HEAD, with its `file:line` drawn on screen. Lines that do not fit are skipped, never rewritten.
- No Gemini voice spend, no publish to dev, no commit unless the owner says so. Voice and publish are separate go-aheads.

## Review Focus

- An excerpt's file changed after the pin: the generator refuses a file that differs from HEAD, and `--check` reports a `source.md` that no longer matches the repo.
- A code line wider than the board, or a code block that runs below y 1560: `tests/content/codebase-tour.test.ts`.
- The voice misreading an identifier (`reserveMany`, `x-agu-session`, `wrangler.jsonc`): the same test fails any camelCase, snake_case or file extension in narration outside a `{written|spoken}` pair.
- A prose sentence in `source.md` that the code does not support: Task 5 has a fresh reviewer check every prose sentence against the repo.
- A cost or limit figure that drifts: part 10 quotes only committed text (`docs/deploying.md`, `wrangler.jsonc`, code constants), never the uncommitted cost estimate.

---

### Task 1: Excerpt generator

**Files:**
- Create: `scripts/codebase-source.ts`, `tests/scripts/codebase-source.test.ts`
- Modify: `package.json` (script `"codebase-source": "node scripts/run-ts.mjs scripts/codebase-source.ts"`)

**Interfaces:**
- Produces: `type Section = { id: string; title: string; prose: string; excerpts: { file: string; from: number; to: number }[] }`; `type Manifest = { sections: Section[] }`; `type Repo = { head(): string; dirty(file: string): boolean; read(file: string): string }`; `renderSource(m: Manifest, repo: Repo): string`; `main(root: string, argv?: string[]): void` (reads `content/codebase-tour/excerpts.json`, writes `content/codebase-tour/source.md`; with `--check` writes nothing and sets `process.exitCode = 1` if the file differs).

- [ ] **Step 1: Write the failing tests** in `tests/scripts/codebase-source.test.ts` with a fake `Repo` (no git): (a) an excerpt of lines 2-3 of a 4-line file renders those two lines byte for byte inside a fenced block under a `file:2-3` heading, after the section's prose; (b) the output starts with `As of commit <head>`; (c) `from` below 1, `to` before `from` or past the file's last line each throw naming the file and range; (d) a file for which `dirty` is true throws a message containing `differs from HEAD`; (e) rendering twice gives identical text.
- [ ] **Step 2: Run** `npx vitest run tests/scripts/codebase-source.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `renderSource` and `main`** in `scripts/codebase-source.ts`. `main` builds the real `Repo` from `git rev-parse --short HEAD`, `git status --porcelain -- <file>` (non-empty means dirty, which includes untracked) and `readFileSync`. Add the npm script.
- [ ] **Step 4: Run** the test file, then `npm run typecheck`. Expected: PASS, no type errors.

### Task 2: Manifest and `source.md`

**Files:**
- Create: `content/codebase-tour/excerpts.json`, `content/codebase-tour/source.md` (generated)
- Modify: `worker/content.gen.ts` (by `npm run content`)

**Interfaces:**
- Consumes: Task 1's `Manifest`.
- Produces: one section per part, ids `s1` to `s10`, in the order of the design's ten parts; each section's `prose` is short factual sentences, each ending with a `(file:line)` reference, and each excerpt covers only lines that fit 40 columns or are needed for context.

- [ ] **Step 1: Read the files each part names** (design doc, "The shape") in parallel and pick the excerpt ranges: parts 1-2 `worker/index.ts`, `worker/env.ts`, `worker/router.ts`; 3 `wrangler.jsonc` assets lines and `package.json` scripts; 4 `migrations/0002_creators_augios.sql` and the R2 key helpers in `worker/augio.ts` and `worker/pipeline.ts`; 5 `worker/augio-api.ts` ask handler and `worker/limits.ts`; 6 `worker/workflow.ts`, `processQuestion` in `worker/pipeline.ts`, `src/agent/loop.ts`, `src/agent/tools.ts` caps; 7 `src/tts/gemini.ts`, `publishAugio`, the poll in `src/player/main.ts`; 8 `scripts/publish.ts`, `worker/creator-api.ts`, `worker/auth.ts`, `worker/token.ts`, `worker/publish-compile.ts`; 9 the three blocks of `wrangler.jsonc`, deploy scripts, the secrets table of `docs/deploying.md`; 10 the `vars` limits in `wrangler.jsonc`, `worker/limits.ts`, `DEFAULT_MAX_RUN_USD`, `TTS_USD_PER_CHAR`, the measured section of `docs/deploying.md`.
- [ ] **Step 2: Write `excerpts.json`** with the ten sections.
- [ ] **Step 3: Run** `npm run codebase-source`, then `npm run content`, then `npx vitest run tests/content tests/scripts/codebase-source.test.ts`. Expected: PASS; `git status` shows only the new content folder and `worker/content.gen.ts` as changed.
- [ ] **Step 4: Run** `npm run codebase-source -- --check`. Expected: exit 0.

### Task 3: The thread

**Files:**
- Create: `tests/content/codebase-tour.test.ts`, `content/codebase-tour/augio.json`, `content/codebase-tour/brief.md`, `content/codebase-tour/thread.json`
- Modify: `tests/content/threads.test.ts:28-31` (ceiling 6 to 12)

**Interfaces:**
- Consumes: `source.md` sections `s1` to `s10`.
- Produces: `thread.json` with 10 parts titled after the design, 3-6 words each.

- [ ] **Step 1: Write the board test** in `tests/content/codebase-tour.test.ts`: for the thread's code elements, every line is at most 40 characters, `y + lines.length * CODE_LINE_HEIGHT` is at most 1560, and every `highlight.to` is below `lines.length`; for every part's narration, outside `{...|...}` pairs there is no camelCase word, no underscore and no `.ts`, `.json`, `.sql` or `.md` extension. Run it. Expected: FAIL, no thread yet.
- [ ] **Step 2: Raise the ceiling** in `tests/content/threads.test.ts` from 6 to 12 parts with a comment that the platform has no cap and the code tour is deliberately long. Run `npx vitest run tests/content/threads.test.ts`. Expected: PASS for existing slugs.
- [ ] **Step 3: Write `augio.json`** (`title` "How augio works, in the code", language `en`, voice `Sulafat`, style and model as `content/claude-code-setup/augio.json`) and a short `brief.md` (audience: the owner who knows the idea; hook: start from the code, not the pitch; no facts).
- [ ] **Step 4: Draft `thread.json`** following `.claude/skills/agu-draft-thread/SKILL.md` steps 1-3 for all ten parts: narration from the section's prose, each identifier as a `{written|spoken}` pair, a title card or box chain to open each part, then a code board of real lines from the excerpt with a `file:line` label and a `highlight` that moves with the narration. Part 1 shows the pinned commit as text.
- [ ] **Step 5: Run** `npm run thread:check -- --slug codebase-tour --parts 10` and `npx vitest run tests/content`. Expected: `OK: valid`, board test PASS. Read every claim row marked `?` and make the sentence match its source line.

### Task 4: Build and look at every frame

**Files:**
- Generated, not committed: `.superpowers/tour/feed/` (silent build), `.superpowers/sheets/codebase-tour/part-N.png`

- [ ] **Step 1: Confirm** the output folders are git-ignored: `git check-ignore .superpowers/tour`.
- [ ] **Step 2: Build** with the fake voice into a separate folder so the stand-in's `public/feed` stays untouched: `npm run thread -- --slug codebase-tour --out .superpowers/tour/feed`. Expected: ten parts written.
- [ ] **Step 3: Make the sheets** `npm run sheet -- --slug codebase-tour`, then Read every PNG. Fix overlap, text off the board, a code block over the monogram or captions, a scene with nothing new, a missing question frame. After each fix repeat Task 3 step 5 and this step.

### Task 5: Fact check and hand-over

- [ ] **Step 1: Run the whole suite and typecheck:** `npx vitest run` and `npm run typecheck`. Expected: all pass. Report any failure by name.
- [ ] **Step 2: Fresh reviewer.** Dispatch one fresh agent on the most capable model with `source.md`, `thread.json` and the repo: check every prose sentence of `source.md` against the code and every narration claim against `source.md`. Fix what it finds with the test or check that failed first.
- [ ] **Step 3: Hand over in one message:** the sheet PNG paths, each part's title, seconds and narration, the claim rows changed, how to watch it (`AGU_PUBLIC=.superpowers/tour npx vite`, silent), the voicing cost from `npm run thread -- --slug codebase-tour --voice gemini --dry`, and that nothing is committed, voiced or published. Wait for the owner.
