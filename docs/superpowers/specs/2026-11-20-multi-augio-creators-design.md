# Many augios, many creators: hosting, look, voice and creator skills

Design, 2026-11-20. Status: awaiting approval. Parent brief: `docs/handoff-augio-mvp.md` (step 4, "multi-tenancy", plus the look and voice parts of steps 3 and 7); read it first, then `docs/spec.md` and `docs/deploying.md`.

## Intent and why

Today the deployment holds exactly one augio: `AGU_SLUG` picks it, its background notes are compiled into the Worker, its main thread ships as static files with each deploy, and nothing in the database says which augio a follow-up belongs to. The owner wants to **upload new augios and share each by its own link**, and wants **creators (the owner now, the pilot partners Cubix and Raul next) to make augios with Claude Code skills**: draft, give it their own look and voice, voice it, publish it. The owner chose the larger scope on 2026-11-20: every augio has its own look (colours, fonts, presence) and voice from the first upload, and the creators craft them through the skills.

Success: the owner runs a skill-driven flow on a laptop, a new augio appears at `https://<host>/<creator>/<name>`, anyone with the link can watch it and ask follow-ups that stay private to their browser, and a second creator with their own token and look can do the same without touching the first creator's augios.

## Goals, non-goals, anti-goals

Goals
- Many augios per deployment, each with a stable link, uploaded at runtime (no redeploy).
- Creators and API tokens from day one, with the account boundary (`creator_id`) in every table and every query, so human login can be added later without migrating data.
- Per-augio language (en, hu, es), theme (colours, fonts, presence) and voice, all carried as validated data.
- Creators need no Google key and no Cloudflare token: voice design, speech and word timing go through the platform.
- Follow-ups private per anonymous browser session and scoped to their augio.
- Skills: onboard (style profile), draft, media, publish. They run from a creator workspace outside this repo.

Non-goals (this round)
- A login UI or dashboard, Clerk or any provider (q29 stays open); billing, Stripe, prepaid balances (spend is only logged); expanders and the footage index; the Shorts skill; the public MIT repo split; custom font upload; moderation and report UI; a creator landing page.

Anti-goals (a failure even if it technically works)
- A creator's upload can show a viewer anything the platform did not validate (a tracking pixel, an arbitrary URL, script).
- One creator can read, change or spend against another creator's augios.
- Text from a creator's profile or notes can change the follow-up agent's instructions (its system prompt stays fixed).
- Adding human login later forces a data migration or a rewrite of the endpoints.

## Constraints

- Cloudflare only: Workers, Workflows, D1, R2, Workers AI; currently the Workers Free plan; D1 and R2 in Western Europe; custom domains on `fuszti.com`; Workflows need the registered workers.dev subdomain.
- Gemini custom voices (`voice_...`) live in one Google project, so only the platform's key can use them. The Cloudflare REST token must never leave the owner's machine. mlx-whisper is Mac-only and creators may use Windows. Hence the platform does voice design, speech and alignment (see "Voice").
- Worker request bodies are capped at 100 MB on Free, so media uploads go file by file.
- The handoff's rules stand: colours and fonts by theme name or hex data only, media by library name only (a free URL is a tracking beacon), caps on shape counts, nothing generated runs in the viewer's browser, the agent's system prompt is fixed.
- "augio" is a working name; record every user-facing use in `GLOSSARY.md` (does not exist yet) and keep it swappable.

## Approaches

- **A. One platform hosts many augios (chosen by the owner).** Augios are uploaded with a creator token into R2 and D1; each has a path link; one player build serves all of them; the look ships as theme data inside the augio. Trade-off: a real trust boundary (uploads), and the player and Worker must stop assuming one augio.
- **B. One deploy per augio or creator.** Simple isolation, but creators would need Cloudflare access, it cannot carry tokens or balances, and every augio is a deploy. Rejected.
- **C. Creators host static files; the platform only answers follow-ups.** Breaks the hosted-page decision (q4), same-origin canvas media (R2 CORS everywhere) and the voice-per-project rule. Rejected.

## Design

Calls marked **(call)** are mine, with the reason; everything else follows the owner's decisions or the handoff.

### Identity and auth: what Coolify teaches, what we build now

Coolify (checked 2026-11-20) is a Laravel app: Fortify for email and password, reset and 2FA, Sanctum for API tokens, Socialite for OAuth providers, and its own team and role tables. It cannot be reused as code or as an identity provider here (PHP, its own database, it authenticates only its own dashboard). Its **model** is the template. What it does that we copy:
- An account is a team; everything is owned by the team, and a token belongs to exactly one team and can never reach another, even with the highest permission.
- API tokens carry a description, an expiry, scopes and (optionally) an access filter; the secret is shown once; a lost token is rolled, not recovered; tokens can be paused or revoked; a token stops working when its creator's role is reduced or they leave.
- Scopes separate dangerous actions: read, write, deploy, delete, read:sensitive, root. Spending money and reading secrets are not implied by write.
- Roles for humans: owner, admin, member; members can only mint tokens up to their own level.

What we build now **(call)**:
- `creators` (the team: id, unique `handle`, display name, status) and `api_tokens` (id, `creator_id`, description, `secret_hash`, `scopes` JSON, `expires_at`, `paused`, `created_at`, `last_used_at`, nullable `created_by`). Token string `augio_<tokenId>_<secret>`; 256 random bits, only a SHA-256 of the secret is stored, so no slow hash is needed. Shown once at creation. Scopes: `read` (list own augios, spend log), `publish` (upload, publish, unpublish), `voice` (design voices, speak: this spends money, so it is its own scope), `tokens` (manage the creator's own tokens: list, create, roll, pause, revoke). A token cannot grant a scope it lacks.
- One function `authenticate(req) -> Principal | null`, `Principal = { creatorId, scopes, via: "token" }`, and one `authorize(principal, scope)`; every creator endpoint starts with them, every query filters by `creator_id`. This is the seam: a session cookie from a login provider later returns the same `Principal` (`via: "user"`) and nothing else changes.
- The platform owner (the person running the deployment, not a creator) creates creators and the first token with `npm run admin -- creator add --handle <h> --name <n> --env dev|prod|local`, which writes to D1 through wrangler and prints the token once. No admin HTTP endpoint exists, so there is nothing to attack. Further tokens: a creator with the `tokens` scope mints them through the API.
- Tokens expire (default 1 year for the pilot, settable), can be paused and revoked; every use updates `last_used_at`.

Left out now, but additive when needed: `users`, `creator_members(role)` and sessions (human login, 2FA, invitations, a dashboard). The candidate that mirrors Coolify's model on this stack is Better Auth on D1 (its organization, API-key and two-factor plugins match team, tokens and 2FA; D1 needs Drizzle or Kysely in front), the alternative is Clerk (q29). Neither is chosen now; the builder must not add either, and must keep every ownership check on `creator_id` so either drops in. Decide when the first creator needs to log into a dashboard instead of using a token.

### Data model (migration `0002`)

- `creators`, `api_tokens` as above.
- `augios`: `id`, `creator_id`, `slug`, `current_version` (null until the first publish), `status` (`live`, `hidden`), timestamps; unique (`creator_id`, `slug`).
- `augio_versions`: `augio_id`, `version`, `status` (`uploading`, `published`), `config` JSON, `manifest` JSON, timestamps; primary key (`augio_id`, `version`). Versions are immutable once published.
- `questions` and `parts` gain `augio_id` and `session_id`. `parts` is keyed (`augio_id`, `session_id`, `n`) with `question_id` still unique; numbering continues after that augio's main thread, per session.
- `daily_counts` scopes extend: `global`, `v:<hmac>` (visitor), `a:<augio_id>`, `c:<creator_id>`.
- `spend_log`: `creator_id`, `augio_id` (nullable), `kind` (`tts`, `stt`, `model`, `search`, `align`), `units`, `usd_estimate`, `at`. Written on every paid call; no balance logic yet.
- The three follow-up rows already in dev are test data and may be dropped.

### Links, storage and serving

- Link: `https://<host>/<handle>/<slug>` **(call)**; the assets binding falls back to `index.html` for non-asset paths (`not_found_handling: single-page-application`), and the player reads the path. `handle` and `slug` are `[a-z0-9-]{2,40}` and a reserved list (`api`, `m`, `assets`, `feed`, `admin`, `a`, `static`, ...) is refused. Path links need no new DNS per augio. `run_worker_first` must include `/m/*` as well as `/api/*`, otherwise the single-page fallback answers media paths with `index.html`. `/` redirects to `/fuszti/claude-code-setup` until a landing page exists, so the dev link already in use keeps working.
- R2 layout: `augios/<creator_id>/<slug>/<version>/<path>`, never reachable except through the Worker. The Worker serves media at `/m/<handle>/<slug>/<version>/<path>` with range requests (generalising today's `serveAudio`), `immutable` cache headers because versions never change, and allow-listed content types.
- Follow-up audio moves under the same augio and session prefix.
- Fonts: a menu of bundled open fonts **(call)** (a serif, a sans and a mono family at least, full Latin-ext for Hungarian and Spanish), referenced by name in the theme; the player lazy-loads only the chosen faces.

### Publishing: upload source, the Worker compiles

**(call)** The creator uploads the *source* of an augio and the voice results, not a finished feed; the Worker validates and compiles, so a creator can never hand the player a forged timed part.

Version contents (paths inside the version): `augio.json` (title, language, theme, voice reference), `thread.json` (authored parts, as today), `speech/part-N.json` (`{ text, mime, durationSec, words[], audio }` from the platform's speak endpoint) and the audio file it names, `clips/*` and `photos/*` (media plus their JSON, as today), `curated/*.md` (notes the follow-up agent may read), `assets/*` (the avatar file named by `theme.presence` when its kind is `avatar`).

Flow: `PUT /api/creator/augios/<slug>/versions/<n>/files/<path>` per file (needs `publish`; size cap 50 MB per file, 300 MB per version, allow-listed extensions and content types, the client's SHA-256 passed to R2 so the Worker never hashes a large body) → `POST .../publish` with a manifest (path, size, SHA-256, content type for every file). The Worker checks every listed object exists with that hash, re-runs `validatePart` on each authored part with the clip and photo libraries built from the uploaded JSON, runs `compilePart` with a replay voice that returns the uploaded speech for exactly the spoken text (the text hash must match), writes `feed.json` for the version, validates `augio.json` (below), and only then sets `current_version` in D1. A failed publish leaves the live version untouched. Unpublish sets `status = hidden`.

Facts checked while designing: `compilePart` never reads audio samples (the monogram's onsets are estimated from caption words in `src/render/onsets.ts`, and the level meter runs in the browser), so a main thread shipped as MP3 compiles exactly like a WAV one. **CPU risk, to measure first:** publish is one plain HTTP request, and the Workers Free plan allows 10 ms of CPU per request; validating and compiling every part of an augio with clips and photos (Valencia) may exceed it, and the follow-up Workflow steps that fit are not evidence for a single request. M1's first task measures `cpuTime` for publishing both existing augios (`wrangler tail --env dev`). If it exceeds the limit, publish runs as a Workflow with one step per part and the publish call returns a status id the CLI polls, the same pattern as follow-ups; Workers Paid ($5 a month) is the fallback and the one cost question that could come back to the owner.

Photo licences are asserted by the creator's uploaded JSON. **(call)** The Worker re-checks each photo's licence against the Wikimedia Commons API at publish (one call per photo) and refuses anything outside the allow list in `docs/spec.md`; a photo not from Commons is refused in this round.

### Follow-ups, sessions and limits

- The player asks `POST /api/a/<handle>/<slug>/session` (Turnstile) and receives a signed token (`session_id`, expiry, HMAC) **(call)**; it keeps it in the browser for 30 days. The id is random; the signature stops anyone minting ids to dodge per-session limits. Reading sessions (q12) **(call)**: the `read` scope can list the creator's own augios' questions: text, status, time and an anonymised session label (a per-augio hash), never an IP or the session id. That is the whole mechanism this round, and it makes the disclosure ("the creator may read questions") true; the platform owner can export any augio's questions with the admin command. Cross-creator reads are a tested failure.
- Republishing does not break sessions: each follow-up stores the `version` it was asked against, and follow-ups are numbered at read time after the *current* main thread, so a republish with more parts cannot collide with numbers a session already saw. Old versions and their media are kept while any session younger than 30 days could still reference them.
- The AI line **(call)**: handoff decision q30 asks for an AI label before the first answer and a spoken AI line in each generated video. The Worker, not the agent, prepends a fixed sentence in the augio's language to every follow-up's narration before it is voiced ("This answer was generated by AI from <creator>'s material."), so `SYSTEM_PROMPT` stays fixed; it costs about 60 more characters of speech per answer. The existing visual "AI follow-up" tag and part footer disclosure stay and are localised (M2); they are taken to satisfy the label-before-first-answer rule for the pilot.
- Follow-up endpoints are per augio: `POST .../ask`, `GET .../ask/<id>`, `GET .../feed` (the main thread of the live version plus this session's follow-ups). Limits: per visitor, per session, per augio and per creator per day, plus the existing global cap, all in `daily_counts`; defaults come from `wrangler.jsonc` and can be lowered per augio.
- The Workflow payload carries `augio_id` and `version`; `pipelineDeps`, the 503 pre-check in `/api/ask` (today `providersFor` plus `curatedFor`) and `publish` all take that augio's language, voice and notes from it, not from the environment. Speech-to-text noise filtering (`isNoiseTranscript`, English only today) must become per-language, since augios will be Hungarian and Spanish.
- The agent reads the version's `curated/*.md` from R2 at question time (cached per isolate by version), uses the version's language, voice and theme-free semantic colours, and validates drafts against the version's photo library. `worker/content.gen.ts` and `AGU_SLUG` stop being used in the cloud; they may stay for the fake local mode and tests.
- Per-augio settings replace per-environment ones in `providersFor`: language, voice id, voice style come from the version's `augio.json`; model, search and keys stay per environment.

### Theme and presence

`augio.json.theme`: `{ colors: { bg, ink, muted, rule, emphasis, link }` as hex, `fonts: { serif, mono }` from the menu, `presence }`. The Worker validates: hex only, contrast against `bg` of at least 4.5:1 for `ink` (WCAG AA, which keeps ordinary brand palettes valid) and at least 3:1 for `muted`, `emphasis` and `link` (all board text is 36 px or larger, so the large-text floor applies), font names in the menu, presence image present in the version and a safe image type. Content stays theme-neutral: scenes keep the semantic names `ink`, `muted`, `emphasis`, `link`, so one `thread.json` renders in any theme. `src/render/theme.ts`'s single constant becomes a `Theme` value passed through frame, captions, monogram and the player's drawing code (29 uses in 5 files). The player also localises its own labels and the disclosure to the augio's language (en, hu, es).

Presence **(call; the owner has not chosen yet)**: the default is the creator's avatar image in a circle with the same voice-reactive glow and a ring pulse at each syllable onset, falling back to the creator's initials; the V.F.A monogram stays available as a built-in presence for the owner's own augios. The size and position rules in `docs/spec.md` ("Look") apply to every presence. The data shape that can express all three is pinned below; which one a creator uses is still their choice. The document the validator ships as the default uses the monogram, because that is what the player draws today.

#### Schema the validator pins (2026-11-28)

These calls close the gaps that left the font menu, the presence shape and a client-side validator undefined. They are builder decisions. A later change edits this section.

**Where `presence` lives.** Inside `theme`, not as its own field of `augio.json`. This section already puts it there. The contents list used to say "presence image name" beside the theme; that name is the avatar file under `assets/`, which a top-level string cannot tell apart from initials or the monogram.

**Presence shape.**

- `{ "kind": "avatar", "image": "<file>" }`. `image` is a lowercase file name ending in `.webp`, `.png`, `.jpg` or `.jpeg`. SVG is refused. The version must contain `assets/<file>`.
- `{ "kind": "initials", "text": "<letters>" }`. `text` is optional. When present it is 1 to 4 Unicode letters and nothing else, so it cannot be a URL. When it is absent, the player derives the letters from the creator's name; that derivation is M2.
- `{ "kind": "monogram" }`. The built-in V.F.A monogram. No file.

**Font menu.** Family names, written in `theme.json` exactly as below, not as CSS stacks. Three of each role. Each face is under the SIL Open Font License and published on Fontsource with a Latin-ext subset, so Hungarian and Spanish are covered and a later milestone can bundle the face without a new licence. `FONT_MENU` in `src/render/theme.ts` is this list.

- serif: STIX Two Text (the face the player already loads), Source Serif 4, Literata
- sans: Source Sans 3, Inter, IBM Plex Sans
- mono: IBM Plex Mono (the face the player already loads), JetBrains Mono, Source Code Pro

`fonts` is `{ serif, mono }`, both required, each a name from that role's list. Sans is on the menu because the design asks for a sans family, and it is not a `fonts` field yet: prose is the serif and code is the mono. A `fonts.sans` key is an unknown field until something on the board uses it. The player still loads only the two faces in `THEME`; accepting the other names is the contract, and loading them is M2.

**Contrast.** Against `colors.bg`, the WCAG 2 relative-luminance ratio (`contrastRatio` in `src/theme/validate.ts`): `ink` at least 4.5:1, and `muted`, `emphasis` and `link` at least 3:1. `rule` has no floor. It is not text. The board uses it as a hairline and as the flat colour behind a clip or photo that has not loaded, and the shipped token `#2B2C2D` on `#101112` is about 1.35:1. A 3:1 floor would reject the only theme the product ships. The "other colours" in call 6 are the three text roles, which is also the list in the paragraph above. The ratio is not rounded: 4.49 fails a 4.5 floor.

**Hex.** `#` and six hex digits. `#RGB`, eight-digit hex, `rgb()` and named colours are rejected. Accepted hex is stored upper case.

**`validateTheme`.** Pure, in `src/theme/validate.ts`, with no `node:` imports, so the Worker, the creator CLI and the skills import the same function. `validateTheme(x, files?)` checks hex, the contrast floors, menu membership and the presence shape. `files` is the version's paths. When it is omitted, an avatar's name and type are still checked and its presence on disk is not, so a skill can judge a proposed palette before the file exists. Publish always passes the version's paths, so a missing avatar is refused there. The creator CLI (`scripts/publish.ts`) runs the check before it spends a voice call. `theme` on `augio.json` is validated when present and is not yet required: the stand-in and the sightseeing fixture have none, and the player still paints from the `THEME` constant. Requiring a theme, and threading it through the renderer, is M2. `DEFAULT_THEME` is `THEME`'s six colours, the two families those stacks name, and `{ "kind": "monogram" }`. It passes.

### Voice through the platform

All under `voice` scope, all logged in `spend_log`, all capped per creator per day (default 20,000 characters, settable) **(call)**.
- `POST /api/creator/voices`: design (`prompted` voice from a description, optional `base_voice`), returns the `voice_...` id and the audition sample (`sample_audio`); `GET` lists the creator's voices; `DELETE` removes one. Voice ids are stored per creator in D1 (the 200 voices per project and the 1-year expiry that resets on use are platform concerns to monitor).
- `POST /api/creator/speak`: text, voice, style, language → WAV (base64 in JSON) plus aligned words, using the same Gemini and Whisper code as follow-ups. The local build keeps `Mp3Tts` (ffmpeg) to ship MP3.
- Replicated voices (a creator's own voice from consent audio) are not in this round.

### Creator workspace, CLI and skills

- Workspace: a folder outside this repo (a path, not `content/<slug>`), e.g. `~/augio/<creator>/` with `profile/` (profile, theme, voice reference, avatar) and `augios/<slug>/` (source, `thread.json`, clips, photos, notes, build output). Scripts take `--workspace`. This keeps the later public-repo split cheap.
- The creator CLI (today's `scripts/*` generalised): `check`, `build`, `sheet`, `speak` (calls the platform), `publish` (uploads, prints the link), `token` (stores the token and API base URL in the workspace's git-ignored config). Local development publishes to `wrangler dev --local` the same way.
- Skills, in this repo's `.claude/skills/` for now, each short, replacing and splitting today's `agu-draft-thread` (215 lines, English only, fuszti.com look hard-coded, ElevenLabs voicing):
  1. `augio-onboard`: analyses the creator's site or channel and writes the style profile: a proposed theme (colours taken from the site, fonts from the menu), teaching style, visual vocabulary, a voice brief; designs the voice through the platform and plays the audition back for the creator to approve; sets the avatar. Never overwrites an existing profile: it writes `*.proposed.*` files and merges only on approval.
  2. `augio-draft`: source material in the creator's language to `thread.json`, reading the profile; per-language narration style (the English guide `docs/narration-style.md` gets Hungarian and Spanish counterparts).
  3. `augio-media`: clips, web recordings and photos (the existing sections moved out unchanged in substance).
  4. `augio-publish`: check, speak, build, sheet review with the owner's approval gate, upload, print the link.
- Profile text reaches the agent only as structured fields or a DATA block, never inside `SYSTEM_PROMPT`.

### Security boundaries (write these into the plan as tests)

- Uploaded files are served from the page's own origin, the classic stored-XSS route, so every `/m/...` response takes its content type from the allow-listed extension (never from the client), carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`. SVG is never accepted (avatars are WebP, JPEG or PNG), and `curated/*.md` and `speech/*.json` are never served at all (only the agent and the compiler read them).
- Every upload and every `augio.json` field is validated server-side; absolute URLs, `data:` and `javascript:` values, unknown element types, unknown fields and over-cap shape counts are rejected. Media is referenced by library name only and the Worker builds every media URL itself.
- Tokens: hash only, constant-time compare, expiry, pause, revoke, scope check on every call, `creator_id` filter on every query, no endpoint reveals whether another creator's slug exists.
- Published versions are immutable; the profile is copied into the version at publish, so editing a profile changes live augios only when republished.
- Session tokens are signed and expire; limits and Turnstile guard session creation and asking.
- Prompt-injection tests extend to curated notes and profile fields written by a creator.

## Milestones (each shippable on the dev environment)

1. **M1, many augios.** Migration, creators and tokens, admin command, upload and publish endpoints with the Worker-side compile, per-augio feed, sessions and follow-ups, notes from R2, player routing by path. Test: publish `claude-code-setup` and `valencia-sightseeing` (clips and photos) to dev as creator `fuszti`, open both links, confirm follow-ups are scoped to the augio and private to a session, confirm a second test creator cannot see or change them, confirm bad uploads are refused.
2. **M2, theme.** `Theme` type and validation, renderer and player threaded, font menu, presence, localised labels. Test: the same `thread.json` renders correctly in the default theme and in a light and a Hungarian-language theme (frame sheets and the e2e suite).
3. **M3, voice through the platform.** Voices and speak endpoints, spend log, caps; the creator CLI's `speak`. M3 runs parallel to M2 (disjoint files) once M1's auth exists.
4. **M4, skills.** The four skills, the workspace layout, the CLI. Test: act as a new creator and make one new augio end to end (the Spanish augio about augio is the planned one), publish it, open its link.

## Left to the builder

Table and column details, error shapes, file-size and rate numbers other than those above, the avatar rendering, `GLOSSARY.md`, how `validatePart` is split so the Worker and the creator CLI share it (`validateTheme` is the pattern: one pure function both import), how retries and double billing in Workflow steps (deferred review finding) interact with spend logging, and the Playwright coverage. The font menu, the presence shape and the contrast floor for `rule` are decided under "Schema the validator pins".

## Calls to check (mine, not the owner's)

1. Links are `/<handle>/<slug>` with a reserved-word list; `/` redirects to `/fuszti/claude-code-setup`.
2. Auth: `creators` plus hashed, scoped, expiring tokens (`read`, `publish`, `voice`, `tokens`), one `authenticate()` seam, tokens minted by the owner through a wrangler-backed admin command (no admin endpoint); human login, Better Auth and Clerk are not chosen or built.
3. The Worker compiles uploaded source (authored parts plus speech results), not a finished feed.
4. Signed 30-day session tokens issued behind Turnstile; follow-ups numbered at read time; versions kept while sessions reference them.
5. Presence defaults to the creator's avatar with initials as the fallback; the V.F.A monogram stays for the owner's own augios. The owner has not chosen this.
6. A bundled menu of open fonts, no font upload; contrast floor 4.5:1 for ink and 3:1 for muted, emphasis and link. `rule` has no floor (it is a hairline and a media placeholder, and the shipped board token sits far below 3:1). The menu and the `rule` decision are pinned under "Schema the validator pins".
7. Photos: Commons only, licence re-checked against the Commons API at publish.
8. Voice: platform endpoints with a 20,000 characters per creator per day cap and a spend log; no replicated voices yet.
9. Creators read anonymised questions of their own augios through the `read` scope; the owner exports on request.
10. The Worker prepends a localised spoken AI line to each follow-up.
11. Workspace outside the repo; four skills (onboard, draft, media, publish) replace `agu-draft-thread`.
12. Publish CPU is measured first; the fallback is a Workflow per publish, and Workers Paid ($5 a month) is the one cost that may come back to the owner.
