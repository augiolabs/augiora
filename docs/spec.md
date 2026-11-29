# Agu specification

Agu is a narrated explainer thread. A viewer stops it, asks a question aloud or in text, and a newly generated follow-up appears in the feed. Decided in the grill-deck session of 2026-10-31.

## Product

- The first prototype is a public thread plus live public follow-ups, launched together.
- Nothing is published before launch. The first public agu is embedded in a blog post on fuszti.com.
- The topic comes from a future blog post, and its raw contents become the thread's source and the curated material. Until then, development and tests use the "Claude Code setup guide" post as a stand-in.
- Each agu has a content folder: the post plus extra background material the owner adds (notes, drafts, references). Every file in it is curated material the follow-up agent can read, and anything in it may be quoted publicly. Decided 2026-10-31.
- A `knowledge/` folder in it (for example a codebase) ships with each version as one text bundle, `knowledge.json`: at most 10 MB of text, 5,000 files and 1 MB per file. The creator CLI leaves out files named like secrets (`.env` but not `.env.example`, key files, SSH keys) and names them, and stops on a well-known token shape inside a file; publish refuses both again. It is never served to browsers. Decided 2026-11-29 (docs/adr/0007-followups-read-a-file-tree.md).
- A local skill with a strong model drafts the main thread's narration and scenes. The owner reviews before publishing.
- Vertical everywhere, including desktop. Mobile web only, with no native app yet.
- Questions can be spoken or typed. Answers appear in the feed within 1-3 minutes while the viewer keeps watching.

## Follow-ups

- A cheap model does the work as an agent, not a single call: a hand-written loop on Cloudflare Workflows, with no framework, capped at 20 model calls (10 until 2026-11-19, 12 until 2026-11-29; the cheap model needed an 11th turn in about one run in four, and reading files by range takes more turns; a turn costs about $0.001).
- Tools: list, read by line range and search (regular expression) a read-only file tree of the version's notes and main thread, one web search, write and run JavaScript in a sandbox that can read the same files, draft scenes, validate scenes including layout, that every scene shows something and that every code line on screen is copied from a file, then finish with the last draft that passed (docs/adr/0007-followups-read-a-file-tree.md). The third passing draft, the call cap and the spend cap also end a run with its last passing draft (docs/adr/0002-hand-written-agent-loop.md).
- Context: the first model call says where the reader paused (part, second, what was being said) and their last five questions in the same reading session with the answers; never another session's.
- Sandbox: no network, no secrets, time and memory caps. Output must pass scene validation.
- Out-of-scope questions get one search, then a follow-up marked as extra research with links, or a text refusal if nothing solid is found.
- Disclosure, stated once: AI generates follow-ups from curated content, and questions go to third-party AI.

## Infrastructure and limits

- Cloudflare Pages, Workers, D1, R2 and Workflows. Hosted TTS: Google Gemini TTS (`gemini-3.8-flash-tts`, decided 2026-11-19; it replaced the ElevenLabs "agu narrator v0" of 2026-10-31). Gemini returns no word times, so Workers AI Whisper times the audio against the script. Delivery rules are in docs/narration-style.md. No VPS and no video rendering for follow-ups. The browser plays scenes.
- Audio served from R2 (another origin) must send `Access-Control-Allow-Origin` for the player origin, because the player loads it with `crossOrigin="anonymous"` for the level meter; without it narration falls back to plain playback with the level at 0.
- MP4 export for YouTube runs on the owner's Mac through a headless browser.
- Budget: $20 a month for AI, about $10 for hosting. Workers Paid is $5 a month.
- Turnstile, a per-visitor daily limit and a global daily limit, with no sign-in. At the limit: "Back tomorrow", and the thread still plays.
- The blog stays script-free. Embed by iframe with the microphone delegated only to agu.fuszti.com, or link from the post if that fails on a real iPhone.

## Board

Decided 2026-11-29. What a scene can draw besides text, boxes, pills and arrows, so an explainer shows a mechanism instead of a list of sentences:

- **Diagram**: nodes and edges that the platform lays out in layers, top to bottom, over the safe area (`src/scene/diagram.ts`). Each node appears on its own marker; each arrow grows once both its nodes show. Validation refuses a label wider than the node the layout gives it. Its nodes and arrows count toward the 40 elements.
- **Stack**: words and code that the platform lays out down the board at fixed sizes, a little above the middle (`src/scene/stack.ts`): `big` (a number), `title`, `line`, `note`, `pill` and `code` items, each on its own marker. It fills its scene, wraps text by the validator's width estimate into even lines, and refuses an item that wraps past its kind's line limit or a stack taller than the column. Compile expands it into text, pill and code elements, which count toward the 40. Follow-ups use it for words and must use it for code, because the model placed them by hand in small type at the top of the board (docs/adr/0008-a-stack-lays-out-words.md).
- **Code panel**: an optional file header, line numbers from `start`, and colours by language (keywords in the link colour, strings between the accent and the ink, comments muted). A highlight is a band in the accent colour with a bar at its edge, and the other lines dim. Code lines are never drawn as ligatures.
- **Motion**: a box's border draws on as an arrow grows; text fades in. Nothing moves for decoration.
- **Text** may be bold for a title card.

## Clips

Decided 2026-10-31. A `clip` element plays a screen recording inside the blackboard frame: a thin chalk-line border, no shadow. The frame defaults to the scene safe area (y 60-1560), clear of the caption band and the monogram. Layout `single`, or `stacked` with the terminal on top (40 %) and the browser below (60 %), each its own recording.

- Timing: the element and its camera keyframes are timed by narration markers, never seconds. The recording's time follows the narration clock (part time since the element appeared × `speed`, from `from`), so it pauses when the narration pauses and holds its last frame at the end.
- Camera: keyframes frame a rect in recording pixels (or centre on it at a `zoom`), eased over 0.9 s.
- Validation: recordings exist, rects lie inside the recording, markers exist. A terminal pane whose text is under 11 px tall on a 390 px phone is a warning, which decides stacked or alternating.
- Assets: `content/<slug>/clips/<name>.mp4` (H.264 for iOS) and `.webm` (VP9) plus a poster frame and a JSON, made by `npm run clip` (docs/recording-a-clip.md). The build copies them to the feed; R2 upload comes with deploy and needs the same CORS header as audio, because the player draws video into its canvas.
- Player: muted, inline `<video>` elements drawn into the canvas; narration is the only sound. The poster shows while a video loads or if it cannot play.
- Follow-ups (decided 2026-11-29, #5): a recording whose JSON says `"followups": "silent"` ships with every version even when the thread does not play it, and a follow-up may show one such recording, muted under the AI voice, cut with `from` and `to` (a pane holds its frame at `to`). Its optional `description` and `timeline` (`[{ from, to, what, file?, lines? }]`, at most 100 moments) reach the agent as `clips/<name>.md`, so it can find the moment a reader asks about. Without `followups`, a recording stays main-thread only. Quotes with the recording's own sound are not available yet (#14).

## Photos

Decided 2026-10-31. A `photo` element shows a free-licence photo inside the blackboard frame: a thin chalk-line border, no shadow, and its credit line always drawn under it.

- Rights: photos come only from free-licence sources, today Wikimedia Commons. Allowed: CC0, public domain, CC BY and CC BY-SA (any version). Refused: NC, ND, fair use, files the source marks non-free, GFDL-only, and unknown or missing licences. The import tool, the photo library loader and scene validation all apply the same allow list (`licenseVerdict` in `src/scene/photo.ts`). Openverse or Unsplash can come later behind the `PhotoProvider` interface in `scripts/photo.ts`.
- Credit (required by CC BY and BY-SA): while a photo is visible, "Photo: <author>, <licence short name>, Wikimedia Commons" is drawn under it in small muted caps, at most two lines. The part's feed entry carries the full credits (author, licence with its URL, the file's Commons page), and the player lists them, linked, under the part title.
- Import: `npm run photo -- search "<query>" [--limit 10]` lists free Commons files with licence, size and author and writes a numbered contact sheet to `.superpowers/photos/search-<query>.png`. `npm run photo -- import "<Commons file title or URL>" --slug <slug> --name <name> [--desc "<one line>"]` reads the licence and author from the Commons API (imageinfo extmetadata), refuses a non-free file before downloading, and writes `content/<slug>/photos/<name>.webp` (at most 2000 px wide), `.jpg` (fallback for iOS before 14) and `.json` (description, size, Commons title, author with HTML stripped, licence and its URL, source page, import date).
- Layout: without `x`, `y`, `w`, `h` the frame is the photo's own shape fitted into the safe area from y 60, with 88 px under it for the credit, so it stays clear of the caption band and the monogram. With both `w` and `h` the photo covers that frame, cropped.
- Camera: keyframes `{at, rect, zoom?, dur?}` in photo pixels, timed by narration markers like clips and computed by the same camera code; the view always covers the frame, and `dur` (seconds, default 0.9) makes a slow Ken Burns move.
- Validation: the photo is in the library, its licence is on the allow list, author and source page are present, rects lie inside the photo, markers exist, the frame plus its credit band lies in the safe area, and the credit fits in two lines.
- Build and player: the build copies the whole photo library into the feed (`/feed/photos/`) and lists it as `photos` in feed.json; R2 upload comes with deploy and needs the same CORS header as audio, because the player draws photos into its canvas. The player loads the active and next part's photos (WebP, else JPEG) and fills the frame with the rule colour until one has loaded.
- Follow-ups cannot import photos (the Worker fetches no images). They may place any photo of the agu's library by name: the Worker reads the library from feed.json, lists names and one-line descriptions to the agent, and validates drafts against it.
- Maps are a later feature.

## Web recordings

Decided 2026-11-01. A fact that can change (opening hours, prices, rules) is shown on its official page rather than
stated: a `record-web` clip scrolls to the passage and marks it with a hand-drawn chalk highlight or underline, the
narration comments on it, and the source stays visible. How to record one: docs/recording-a-clip.md.

- Quotation, not re-publication: at most 15 s of one page per clip, showing only the passage the narration discusses,
  and the narration comments on it (never just reads the page out).
- Source always visible: the URL strip is burned into the recording and the player pins the page address over the
  pane while the camera zooms. The credit line under the frame reads "Source: <site>, page as of <date>" (the record
  date from the clip JSON), like a photo credit; the frame's default height leaves room for it.
- Official pages only (the venue, the city, the operator), public pages only: never a logged-in page, never personal
  data (names, faces in user posts, reviews, accounts, booking details) on screen.
- Do not zoom the camera into third-party photos on the page; photos come from Wikimedia Commons ("Photos").
- Cookie banners are closed before recording, preferring reject or only necessary.
- Camera: a keyframe may frame a recorded mark by label, `rect: "event:<label>"` with optional `pad` (clip px,
  default 32), resolved to the event's box when the part is validated and compiled.
- A recording is dated: re-record when the page changes or the date gets old before a publish.

## Launch gate

The owner rates 10 test follow-ups, including searched ones, and they pass prompt-injection tests through both questions and web pages.

## Providers

Decided 2026-10-31. Each provider is real when its key or binding is present and `USE_FAKES` is not `"true"`; otherwise it is the scripted fake.

- Model: OpenRouter with zero-data-retention routing, `AGU_MODEL` (default `deepseek/deepseek-v4.1-flash`). A run stops once reported spend passes `AGU_MAX_RUN_USD` (default $0.05), with its last passing draft or a refusal.
- Search: Tavily, basic depth, at most 5 results. Results stay untrusted data.
- Speech-to-text: Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo` through the `AI` binding. Noise transcripts such as "Thank you." count as no question.
- Curated material: every `.md` in `content/<AGU_SLUG>/` (default `stand-in`), listed at build time by `npm run content`.
- Voice: Gemini TTS (`GEMINI_VOICE`, a prebuilt name or a stored custom voice id; `GEMINI_TTS_MODEL`; `AGU_VOICE_STYLE`), timed by Workers AI Whisper with `AGU_LANGUAGE` (default `en`) through the `AI` binding (`LOCAL_STT_URL` in local dev). Real mode needs `GEMINI_API_KEY` and a Whisper; without them the Worker answers 503.
- Daily limits: 3 questions overall and 2 per visitor at launch (50 and 20 on the dev environment); raise from measured Gemini cost (q17).

## Still open

- Model (q16): DeepSeek V4.1 Flash is the default; the comparison against Haiku 5.5 and GLM-5.3 Flash is not finished.
- Daily limits (q17): raise from measured cost and ElevenLabs usage after launch.
- Photos: whether crops and Ken Burns zooms of a CC BY-SA photo make the part an adaptation that must be shared alike is not settled; the owner decides before a public launch with BY-SA photos (CC0, public domain and CC BY avoid the question).
- STT: Whisper on real iPhone `audio/mp4` and Android `audio/webm` recordings is untested; local dev cannot reach Workers AI.

## Look

An augio paints in its creator's theme (`theme` in augio.json: six colours, a serif and a mono from the font menu, and a presence), and the canvas, the page around it and the native controls follow it; follow-ups use the same theme. The presence is the monogram, or the creator's initials in a hairline ring whose disc fills with the emphasis colour as the voice speaks (an avatar shows the initials until the player loads avatar images). Decided 2026-11-29 (M2 of docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md). An augio without a theme, and every follow-up of one, follows the fuszti.com blog design: black and white blackboard, dark `#101112`, ink `#ECEAE3`, muted `#8F8E88`, rule `#2B2C2D`. Colour only as chalk: yellow `#E8CB6A` for emphasis, blue `#8EBBE3` for links. STIX Two Text, with IBM Plex Mono only for code. Never add labels or letters onto the monogram. The avatar is the 14-piece V·F·A monogram: its strokes brighten with the voice and, at each syllable-like onset of the narration, one of its six triangular facets fills with translucent yellow chalk (about 50 % at peak, 40 ms attack, 160 ms decay) inside a soft halo, like a crystal catching the voice (never one of the last two lit); it rests at pauses and at the end.
The monogram is the speaker's presence, like a face-cam picture-in-picture rather than a watermark, so it takes 22 % of the frame width (compared with 18 % and 28 % at 390×844: 18 % lost the flashes at arm's length, 28 % crowded the captions). It sits bottom-right, its right edge on the scene safe-area edge (x 1020) and its bottom one side margin (60 px) above the frame bottom, the same place in every part; scenes own y 60-1560 above it.
Captions are short phrases (2-5 words, ≤ 28 characters per line, ≤ 2 lines, never across a sentence end or a pause, shown ≥ 0.6 s) in italic STIX Two Text, the word being spoken in yellow chalk; they sit left of the monogram with their last baseline on its bottom, so the two form one bottom band.
