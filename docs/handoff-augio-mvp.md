# Handoff: augio MVP

Written 2026-11-18 at the end of the grill-deck session `~/.grill-deck/augio-mvp` (43 decisions). This document is the brief for the next Claude Code session, which plans and implements the MVP. Read it, then `docs/spec.md` (the agu prototype spec, partly superseded below), then the code.

"augio" is the internal working name (renamed from "agu"). The public name comes later, so record every user-facing use of the name in a `GLOSSARY.md` and keep it swappable.

## What changed since the agu prototype

The prototype on branch `agu-local-core` is one English agu per deployment (`AGU_SLUG`), a shared public feed of follow-ups, ElevenLabs voice and the fuszti.com look for everything. Nothing is deployed. The MVP turns it into a small multi-creator service for three pilot partners.

| Area | Prototype today | MVP decision |
|---|---|---|
| Creators | You only | Three partners: your blog, Cubix course, Raul's channel "Más que torno" |
| Making augios | Local skill in this repo | Partners run an open-source skill themselves, with your help |
| Language | English only | Author sets each augio's language (EN, HU, ES); everything follows it |
| Follow-ups | Shared public feed | Private per anonymous browser session |
| Voice | ElevenLabs eleven_v4 | Google Gemini TTS 3.8 Flash or Flash-Lite, plus word alignment |
| Look | fuszti.com blackboard for all | Per-creator style profile |
| Visuals | Fixed element library | Library extended per augio; hosted agent writes throwaway expanders in the sandbox |
| Accounts | None | Creator accounts with upload tokens (provider open, see q29) |
| Payment | Your budget | Prepaid money balance per creator account, invoiced by hand |

## Partners and what each needs

**Cubix (pilot in your AI-engineering course).**
- One augio per module, embedded in the course.
- The course has modules 0-7 on the platform, not 6, so confirm the count.
- The course is Hungarian (videos, slides, transcripts) and the code is English. Workspace: `~/workspace/cubix/workspace`.
- Must have: good graphics, AI narration and screen recordings.
- Follow-ups use precomputed what-if variants that you run ahead, for example "another embedding model". Live code runs come later.
- Cubix runs on the Webuni platform. Whether a lesson can hold an iframe with microphone access is unknown, so ask them. Fallback: link out.
- Cubix buys credits on your account, and asked for cost estimates. Send measured costs after the voice probe and a pilot week, not guesses.

**Raul, "Más que torno" (Spanish YouTube channel).**
- The channel: https://youtube.com/@masquetorno, about 101K subscribers, 661 videos, manual lathe machining.
- His biggest pain is cutting Shorts from long videos. The MVP includes a Shorts-from-long-video skill, and each Short points to the augio through a related long video, because Shorts links aren't clickable.
- His long videos link the augio page in the description and the pinned comment.
- How his Shorts sound (his own voice, AI narration or workshop sound with captions) is decided after his interview (q34).
- Safety: wrong machining advice can injure someone, see "Safety and law".

**Your blog (fuszti.com, English).**
- The blog stays script-free. Embed with an iframe, with the microphone delegated only to the augio origin, or link if that fails on a real iPhone.

**Before building, collect needs (q11, q38).**
- Show each partner a demo, then a short interview prepared per partner.
- Demos:
  - Cubix: an example augio from your own course, in Hungarian.
  - Raul: an augio that explains augio itself, presumably in Spanish.
- These two demos are also the first real test of the skill, voice and footage index.

## Decisions by area

### Product
- Each augio has a hosted page, embedded where a partner's site allows (q4).
- Opening an augio starts an anonymous session (random id in the browser, no login). Follow-ups live only in that session, and are kept in the browser for 30 days. You and the creator can read all sessions, anonymised, and the disclosure says the creator may read questions (q12, q26).
- Follow-ups reuse uploaded footage: the agent picks clips and sets camera moves, with no new recording (q15).
- Footage is indexed locally by the creation skill at build time (transcript plus frame descriptions). The creator corrects it, and the platform stores a small index the agent searches (q28).
- No sound effects or music in the first version (q37, q39).

### Creator tooling
- **Open source:** a clean public MIT repo before partners start, holding only augio creation, onboarding and the Shorts skill (q23, q32). Remove SymphonIQ wording, private URLs and personal settings.
- **Style profile:**
  - Onboarding analyses the creator's site and channel and writes a style profile in their workspace (q7, q24).
  - The profile covers look, narrator voice (designed by prompt with Google TTS, q37), teaching style, visual vocabulary (for example UML diagrams for Cubix, footage-led editing for Raul) and editing style.
  - The skill is never forked: updates must not overwrite a profile.
- **Local install (q22):**
  - Creators need Claude Code plus one removable kit folder: uv, Python, ffmpeg from `imageio-ffmpeg`, and Playwright Chromium, all pointed into it with `UV_UNMANAGED_INSTALL`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `UV_TOOL_DIR` and `PLAYWRIGHT_BROWSERS_PATH`.
  - Tested on Mac: 688 MB, nothing written outside the folder, and H.264, VP9, AAC and Opus all present.
  - Still to do: the Chromium download step (it failed on a train network), and one Windows test before Raul installs.
- **Publishing:** a CLI command in the skill uploads a built augio to the creator's account with an API token (q21).

### Hosted follow-up agent
- **Model:** cheap, by default DeepSeek V4.1 Flash on OpenRouter with zero-data-retention routing, or a strong GLM model.
- **Loop:** the existing hand-written loop on Cloudflare Workflows, capped (spec.md).
- **Answers:** cited answers only from the creator's material, with "I don't know" allowed. One web search, whose results are treated as untrusted data (q30).
- **Visuals (q33, q36):**
  - Creator-written expanders, plus expanders the hosted agent writes itself from the start, all run in the server QuickJS sandbox.
  - An expander takes parameters and returns timed layers keyed by narration markers, not per-frame draw ops.
  - Colours and fonts are referenced by theme name only; media by library name only, because a free URL becomes a tracking beacon.
  - Shape counts are capped.
  - Nothing generated runs in the viewer's browser.
  - Probe result: filling a creator-written expander's parameters was valid 6/6 at about $0.0005. The agent's own expanders were valid only 3/6 after repairs, at about $0.007, and two hit the 4,000-token output cap. Tune the output budget, repair turns and model for this step before launch.
- **Abuse protection (q40):**
  - Turnstile
  - per-session and global caps
  - a cheap on-topic check before the agent runs
  - signed short-lived session tokens
  - per-creator spend alerts

### Voice and speech
- **TTS:** Google Gemini TTS, `gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts`, through the Gemini API Interactions endpoint `POST /v1beta/interactions` (q8).
  - Style goes in `annotations` (`speech_metadata`), the voice in `generation_config.speech_config`.
  - There is no language field; the language is auto-detected.
  - Voices tried: Sadaltager (knowledgeable male), Sulafat (warm female).
  - Estimated $0.015-0.023 per answer now, roughly double from 2027.
- **Word timings:** Google returns none, so align after synthesis.
  - On Cloudflare, use Workers AI `@cf/openai/whisper-large-v3-turbo` with `language` set. Its schema lists `segments[].words[]` with start and end, at about $0.0005 a minute.
  - Match the recognised words to the known script in code (sequence alignment over normalised tokens).
  - Fallback: Groq Whisper with `timestamp_granularities=word`.
  - Locally, mlx-whisper matched 100% of Spanish and 97% of Hungarian words, with no drift. The miss was "RAG-ben" heard as "rákban", so English terms in Hungarian need care.
  - First task: test one Hungarian clip on Cloudflare.
- **Speech-to-text for questions:** Workers AI Whisper with the augio's language (spec.md).

### Money
- Creators or institutions pay; viewers use augios free (q16).
- Credits are money: each creator account holds a prepaid balance, charged the actual cost of each answer (model, search, voice, speech-to-text) plus a margin. At zero, follow-ups stop (q31).
- During the pilot you invoice partners and set balances by hand. Stripe Checkout with Billingo or Számlázz.hu invoices comes later, after an accountant check on VAT timing for prepaid credit, EU OSS, and whether to notify the central bank MNB (q43).
- Measure per answer (q18):
  - questions, completion, return sessions
  - a two-tap helpful/not-helpful rating, and a wrong-answer report with one optional line
  - cost split by component, and seconds from question to playable answer
  - the source channel
  - no names or profiles

### Platform
- Cloudflare, as built: Pages, Workers, Workflows, D1, R2, Workers AI and Turnstile (q35).
- Workers Paid ($5 a month) is needed for the sandbox.
- R2 audio, video and photos need CORS for the player origin (spec.md).

### Safety and law
These are research summaries, not legal advice.
- **Adopted (q30):**
  - an AI label in the player before the first answer, plus a spoken AI line in each generated video
  - cited answers only from the creator's material
  - a report button
- **Machining:** follow-ups attribute advice to the creator's background content and say augio can't take responsibility (q20).
  - Research says a disclaimer likely can't exclude injury liability under the new EU Product Liability Directive (software is a product from 9 Dec 2026).
- **Deferred until beyond the three partners (q42):**
  - a machine-readable AI mark (EU AI Act Art. 50, possibly from 2 Dec 2026)
  - privacy basics: a notice, processor agreements and retention, because questions and voice are personal data under GDPR
  - a lawyer's liability check
- **Recorded risk:** Raul's and your blog's augios reach the public during the pilot, so these duties may already apply.

## Still open on the deck
- **q1, what the MVP must prove.** The recommendation is the Cubix pilot plus Raul's Shorts tool first, with augio on his channel and your blog following. You wanted this answered from the partner interviews.
- **q29, creator accounts.** The deck recommends Clerk: hosted, free to 50,000 users, with API keys for the CLI built in. Hand-issued tokens are the pilot fallback. Clerk's EU data location is unconfirmed. Alternatives are Better Auth on D1, or Cognito if on AWS (not chosen).

## Repo state to know
- **Branch:** `agu-local-core`, 47 commits, not pushed, not merged to `main`.
- **Unreviewed commits:** everything after Task 7 (`c1cfb19`) was committed outside the reviewed task loop and never had the planned whole-branch review. That covers the voice, mic, Whisper, Tavily, limits, clips, photos, web recordings and the Valencia augio. Review it before building on it. The SDD ledger is in `.superpowers/sdd/2026-10-31-agu-local-core/progress.md`, with deferred minors per task.
- **Uncommitted changes:** a modified `worker/content.gen.ts`, an untracked `content/claude-code-setup/habits.md` and a `.DS_Store`. They were left as found, so check them before committing.
- **Keys in `.dev.vars`** (git-ignored; names only, never print values):
  - `GEMINI_API_KEY`: valid on 2026-11-18.
  - `OPENROUTER_API_KEY`: valid after a fix on 2026-11-18.
  - `ELEVENLABS_API_KEY`: invalid.
- **Cloudflare:** `wrangler` is logged in to the account that holds `fuszti.com`, and R2 is enabled. No Worker is deployed yet.

## Probes and evidence
All in `~/.grill-deck/augio-mvp/probes/`:
- `kit/`: one-folder creator kit install on Mac.
- `voice/`: Gemini TTS clips, `render.py`, `align.json` with word timings.
- `visual-code/`: sequence-diagram expander, Workers sandbox harness, model test results (`results2.json`) and rendered frames.

The deck itself (`~/.grill-deck/augio-mvp/state.json`) holds every card with its research, and the visuals are in `visuals/`. Background notes are in the Obsidian vault: `agu-format-brief.md`, `brand-strategy.md`, and `transcripts/2026-10-31-15-32-14.md` (the augio platform idea).

## Suggested order for the next session
1. Review the unreviewed commits on `agu-local-core`. Then, with your OK, settle q1 and q29.
2. Check Gemini TTS plus Cloudflare word alignment on one Hungarian clip, then switch the voice provider.
3. Make the two demos (Cubix Hungarian lesson, the Spanish augio-about-augio), which tests multi-language, the style profile and the footage index.
4. Add multi-tenancy: creator accounts, upload CLI with tokens, per-augio language, private sessions, money balances and spend logging, on-topic check, signed session tokens.
5. Build the expander pipeline (timed layers, theme names, library media, caps), then tune the agent's own expanders against the probe set.
6. Build the Shorts-from-long-video skill for Raul.
7. Prepare the public skill repo, and add the AI label and the report and rating UI.
8. Deploy to Cloudflare. Run a pilot week, then send Cubix measured costs.
