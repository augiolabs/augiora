# Agu specification

Agu is a narrated explainer thread. A viewer stops it, asks a question aloud or in text, and a newly generated follow-up appears in the feed. Decided in the grill-deck session of 2026-10-31.

## Product

- The first prototype is a public thread plus live public follow-ups, launched together.
- Nothing is published before launch. The first public agu is embedded in a blog post on fuszti.com.
- The topic comes from a future blog post, and its raw contents become the thread's source and the curated material. Until then, development and tests use the "Claude Code setup guide" post as a stand-in.
- Each agu has a content folder: the post plus extra background material the owner adds (notes, drafts, references). Every file in it is curated material the follow-up agent can read, and anything in it may be quoted publicly. Decided 2026-10-31.
- A local skill with a strong model drafts the main thread's narration and scenes. The owner reviews before publishing.
- Vertical everywhere, including desktop. Mobile web only, with no native app yet.
- Questions can be spoken or typed. Answers appear in the feed within 1-3 minutes while the viewer keeps watching.

## Follow-ups

- A cheap model does the work as an agent, not a single call: a hand-written loop on Cloudflare Workflows, with no framework, capped at 12 model calls (10 until 2026-11-19; the cheap model needed an 11th turn in about one run in four, and a turn costs about $0.001).
- Tools: read curated content, one web search, write and run JavaScript in a sandbox, draft scenes, validate scenes including layout, review the draft against sources.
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

## Clips

Decided 2026-10-31. A `clip` element plays a screen recording inside the blackboard frame: a thin chalk-line border, no shadow. The frame defaults to the scene safe area (y 60-1560), clear of the caption band and the monogram. Layout `single`, or `stacked` with the terminal on top (40 %) and the browser below (60 %), each its own recording.

- Timing: the element and its camera keyframes are timed by narration markers, never seconds. A screen recording's time follows the narration clock (part time since the element appeared × `speed`, from `from`), so it pauses when the narration pauses and holds its last frame at the end. A talking-head part is the exception: the recording is the clock (below).
- Camera: keyframes frame a rect in recording pixels (or centre on it at a `zoom`), eased over 0.9 s.
- Validation: recordings exist, rects lie inside the recording, markers exist. A terminal pane whose text is under 11 px tall on a 390 px phone is a warning, which decides stacked or alternating.
- Assets: `content/<slug>/clips/<name>.mp4` (H.264 for iOS) and `.webm` (VP9) plus a poster frame and a JSON, made by `npm run clip` (docs/recording-a-clip.md). The build copies them to the feed; R2 upload comes with deploy and needs the same CORS header as audio, because the player draws video into its canvas.
- Player: muted, inline `<video>` elements drawn into the canvas. The poster shows while a video loads or if it cannot play. Sound is the part's narration: synthesized, or, for a talking-head part, the recording's own voice played from an extracted track. The video stays muted either way. Follow-ups cannot use clips.

### Talking to camera

Decided 2026-11-28. A part may use a clip's own voice as its sound, instead of synthesized narration. The creator imports the take with `npm run clip -- import <file> --slug <slug> --name <name> --audio` (the mp4 keeps an AAC track; the webm stays a silent picture fallback; the clip JSON sets `audio: true`). The part names that clip:

```json
{ "title": "…", "narration": "[hi] The words they actually said.", "speech": { "clip": "hi-there" }, "scenes": [ … ] }
```

- The narration is the transcript. Markers and `{caption|spoken}` work as they do for synthesized parts, and captions show the transcript. Word times come from aligning the recording (Whisper, the same aligner as Gemini) against that transcript at build and publish. The Worker never calls a voice or an aligner for these parts: it replays `speech/part-N.json` the way it replays uploaded speech. `textSha256` is the hash of the transcript, so a changed word is a new publish and a new alignment. Alignment still accepts a transcript when about 80% of its words are recognised and interpolates the rest; a larger mismatch fails.
- One speech clip per part, and it is on screen the whole time: one pane, `from` 0, `speed` 1, its scene marker at the first word, lasting until the narration ends. No `[pause]` markers and no voice tags — the recording's own silences and tone are the performance. The style lint does not apply; a transcript is not a TTS script. The transcript may be up to 8000 characters. The face does not fade in or out.
- Clock: part time and recording time are the same. The player still plays an `<audio>` element, and that file is a mono 64 kbit/s MP3 extracted from the clip (`audio/part-N.mp3`), not the mp4. The video stays muted and is seeked back when it drifts more than 80 ms while playing (a silent screen recording may drift 300 ms). Other panes in the same part, and every synthesized part, keep the narration clock. The level meter reads the audio element, so the monogram still follows the voice. The monogram stays where it always sits, including over a face.
- A thread may mix synthesized parts and talking-head parts. The voice changes between them; the platform does not match loudness. Follow-ups stay synthesized in the creator's TTS voice and cannot set `speech`. The existing "AI follow-up" label and the spoken AI line are the disclosure that the answer is generated.
- Build and publish take `--aligner cloudflare|local` for these parts instead of a voice. A thread of only talking-head parts does not call TTS. `npm run thread` and `npm run publish` with `--dry` count 0 voice characters for them.
- Caps are unchanged: 50 MiB per file, 300 MiB per version. A 1080×1920 H.264 take at about 2.5 Mbit/s fits roughly two and a half minutes in one file; a longer take is split. The platform does not transcode and does not raise the cap.
- iOS: the video is muted and inline, so the existing first tap unlocks the audio element and part changes swap that element's source, as they do for synthesized narration. The video is never unmuted. Extracted audio uses the same CORS header as narration; the video is drawn into the canvas and already needs that header. It is not routed through Web Audio.
- The speech file's duration and the clip's duration may differ by at most half a second. A larger gap is a different take and publish refuses it.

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

- Model: OpenRouter with zero-data-retention routing, `AGU_MODEL` (default `deepseek/deepseek-v4.1-flash`). A question is refused once reported spend passes `AGU_MAX_RUN_USD` (default $0.05).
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

All generated content follows the fuszti.com blog design: black and white blackboard, dark `#101112`, ink `#ECEAE3`, muted `#8F8E88`, rule `#2B2C2D`. Colour only as chalk: yellow `#E8CB6A` for emphasis, blue `#8EBBE3` for links. STIX Two Text, with IBM Plex Mono only for code. Never add labels or letters onto the monogram. The avatar is the 14-piece V·F·A monogram: its strokes brighten with the voice and, at each syllable-like onset of the narration, one of its six triangular facets fills with translucent yellow chalk (about 50 % at peak, 40 ms attack, 160 ms decay) inside a soft halo, like a crystal catching the voice (never one of the last two lit); it rests at pauses and at the end.
The monogram is the speaker's presence, like a face-cam picture-in-picture rather than a watermark, so it takes 22 % of the frame width (compared with 18 % and 28 % at 390×844: 18 % lost the flashes at arm's length, 28 % crowded the captions). It sits bottom-right, its right edge on the scene safe-area edge (x 1020) and its bottom one side margin (60 px) above the frame bottom, the same place in every part; scenes own y 60-1560 above it.
Captions are short phrases (2-5 words, ≤ 28 characters per line, ≤ 2 lines, never across a sentence end or a pause, shown ≥ 0.6 s) in italic STIX Two Text, the word being spoken in yellow chalk; they sit left of the monogram with their last baseline on its bottom, so the two form one bottom band.
