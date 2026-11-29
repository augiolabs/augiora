---
name: agu-draft-thread
description: Use when turning a blog post (content/<slug>/source.md) into an agu main thread, drafting or redrafting content/<slug>/thread.json narration and scenes, checking a drafted thread's frames, or voicing an approved agu thread with ElevenLabs.
---

# Drafting an agu main thread

A blog post becomes `content/<slug>/thread.json`: a few narrated vertical parts whose scenes appear on markers in the
narration. The owner reviews every draft before anything is voiced or published.

**Core rule: the thread retells the post.** Every number, name, command and claim comes from the grounding sources
(`GROUNDING_FILES` in `scripts/thread-check.ts`): `source.md` (the post), `brief.md` (the owner's direction: hook
and framing lines only, read it first) and `changed-since.md` (owner-approved news since the post). Other `.md` files
in the folder are background for you to understand the post; a fact found only there stays out of the main thread
(the thread is embedded in that post). `npm run thread:check` enforces the mechanical half.

Inputs: `slug` (kebab-case) and `parts` (default 3). Read first: `docs/narration-style.md`, the "Look" section of
`docs/spec.md`, `src/scene/types.ts`, and `content/stand-in/thread.json` as the worked example.

## Workflow

Copy this checklist and tick it off:

```
- [ ] 1 Outline      one idea per part, hook first; owner sees the outline only if asked
- [ ] 2 Narration    per docs/narration-style.md, 30-60 s per part
- [ ] 3 Scenes       blackboard design, markers drive scenes
- [ ] 4 Check        npm run thread:check -- --slug <slug> --parts <n>   -> OK
- [ ] 5 Build        npm run thread -- --slug <slug>                     (fake voice)
- [ ] 6 Frames       npm run sheet -- --slug <slug>; Read every PNG; fix; repeat 4-6
- [ ] 7 Owner review hand over; wait for an explicit approval
- [ ] 8 Voice        only after approval: --dry, report characters, then build
```

### 1. Outline
List the post's ideas and pick `parts` of them. Part 1 opens with the hook: the reader's pain or the surprising
fact, in the first sentence. One idea per part; the title (`title`) names it in 3-6 words. Note, per part, the source
sentences it draws on.

### 2. Narration
- 470-930 spoken characters per part (30-60 s at the build's 15.5 chars/s), at most 1200 raw characters.
- The friend-to-one-person voice of the style guide: short sentences, no hype words, no CAPS, at most one `!`.
- 1-3 soft tags per part where the tone really changes: `<warmly>`, `<curious>`, `<thoughtful>`, `<lightly amused>`;
  `<excited>` at most once, at the real payoff.
- Say it aloud in your head. Every term the voice would misread becomes `{written|spoken}`: acronyms outside the
  known list (`{WSL|W S L}`), versions (`{Node 18|Node eighteen}`), commands and paths (`{/compact|slash compact}`,
  `{CLAUDE.md|claude dot M D}`), odd product names (`{BookStack|book stack}`).
- A question to the viewer ends with `?` and is followed directly by `[pause1]` (`[pause2]`…); the question must be on
  screen at that moment.

### 3. Scenes (fuszti.com blackboard)
- A marker is `[name]` (letters and digits) placed before the word it times. `s` and `end` are reserved: an element
  with `at: "s"` appears with its scene, `until: "end"` is the default.
- Each scene starts on a marker; an element appears on the marker of the word that names it. Two or more scenes per part.
- Canvas 1080×1920, safe area x 60-1020, y 60-1560 (below it, the caption phrases and the monogram share one bottom band). Text size ≥ 36. Estimated width is 0.5 × size × characters. Without `maxWidth` that width must fit from x to 1020. With `maxWidth` the text wraps on spaces: every word must fit in `maxWidth`, each line stays inside x 60-1020, and baselines step 1.3 × size down from y and must not pass 1560. Code: ≤ 40 characters per line, 44 px per line. ≤ 40 elements per part.
- Colours are chalk: `ink` for content, `muted` for asides, `emphasis` (yellow) for the one thing to remember,
  `link` (blue) for names of tools or links. Never draw on or near the monogram (bottom-right, 22 % of the width, below y 1560).
- Patterns that work (see the stand-in): a title card (size 150 + muted subtitle), a ✓ list (✓ at x 60 in
  `emphasis` on its own marker, text at x 140), a code block appearing on the marker that names the command, a box
  chain with arrows for steps, one big number (size 200) for a key figure.
- A place, building or thing the viewer should recognise gets a real photo (see "Photos"), not a drawn box with its name.
- Code lines and on-screen numbers are copied from the source, not paraphrased.

### 4-6. Check, build, look
```bash
npm run thread:check -- --slug <slug> --parts 3   # schema, style lint, 30-60 s, grounding, claim table
npm run thread -- --slug <slug>                   # fake voice, writes public/feed
npm run sheet -- --slug <slug>                    # .superpowers/sheets/<slug>/part-N.png
```
- `thread:check` exits 1 with one line per problem. Fix them all. Then read every claim row marked `?`: the
  sentence must say what its source line says. If it does not, rewrite it closer to the source.
- Read every sheet PNG with the Read tool. Each frame is a settled scene, a question pause or the end. Fix text that
  overlaps, runs off the board or crowds the captions; an element that never shows; a pause frame without its
  question; a scene with nothing new on it. Then repeat 4-6.
- The sheet uses its own Vite server (port `AGU_SHEET_PORT`, default 5193, next free port if taken) and a temp feed;
  it does not touch public/feed. `npx vitest run` also checks every `content/<slug>/` thread.

### 7. Owner review
Hand over in one message: the sheet PNG paths, each part's title, seconds and full narration, the claim rows you
changed, and how to watch it: after step 5, `npx vite` and open the printed URL (fake voice is silent).
Wait for an explicit "approved" (or edits, then back to step 2). Silence or "looks fine so far" is not approval.

### 8. Voice (only after approval)
```bash
npm run thread -- --slug <slug> --voice elevenlabs --dry   # prints the characters a build would spend
```
It needs `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` (env or `.dev.vars`) but spends nothing. Report that
number to the owner and wait for a go. Then run the same command without `--dry`. Unchanged parts come
from `.cache/tts` and cost nothing; over 5000 characters the build refuses without `--force`, which only the owner
may ask for. Report the characters spent (the build prints them).

## Screen-recording clips

A `clip` element plays the owner's screen recordings inside a chalk-line frame, on the narration clock: it starts with
the element, pauses when the narration pauses, and holds its last frame at the end. Recordings live in
`content/<slug>/clips/` (how they get there: `docs/recording-a-clip.md`). Only the main thread can use them;
follow-ups cannot. Never invent a recording: if one would explain better than a drawing and none exists, add
`CLIP WANTED: part N, marker [x], what to record` to the owner hand-over and draw the scene meanwhile.

1. **Look at the recordings.** `ls content/<slug>/clips/*.json` gives each name, size, duration, kind and `fontPx`.
   Read the frame sheets `.superpowers/clips/<slug>/<name>-sheet-N.png` (one frame per second, yellow grid in clip
   pixels, blue boxes for record-web events). Pick the seconds and rects that show what the narration says.
2. **Place the element.** A clip usually is the whole scene: `at: "s"`, nothing else drawn over it (a title above it
   needs `y`/`h` on the clip so they do not overlap).
   ```json
   { "type": "clip", "at": "s", "layout": "stacked",
     "panes": [
       { "src": "qa-terminal", "from": 4, "camera": [{ "at": "prompt", "rect": [0, 520, 1000, 380] }] },
       { "src": "qa-browser", "speed": 1.5, "camera": [{ "at": "pause", "rect": [400, 300, 700, 500] },
                                                       { "at": "wide", "rect": [0, 0, 1920, 1200] }] }
     ] }
   ```
   - `layout`: `single` (one pane, the whole frame) or `stacked` (two panes: first on top with 40 % of the height,
     usually the terminal; second below with 60 %, usually the browser). The frame defaults to the safe area, x 60, y 60,
     960 × 1500, which ends above the captions and the monogram; `x`, `y`, `w`, `h` move or shrink it inside that area.
   - `from`: seconds into the recording where it starts; `speed`: 0.25-4. Both are recording coordinates; the
     element itself is timed by markers like every other element.
   - `camera`: keyframes `{at: marker, rect: [x, y, w, h]}` in clip pixels. From its marker the camera eases (0.9 s)
     to frame that rect; before the first keyframe the whole recording shows. Optional `zoom` (1-8) centres on the rect
     at that multiple of the whole-recording scale instead of fitting it. Put a marker on the word that names what the
     camera moves to, as with any element.
3. **Stacked or alternating.** `npm run thread:check` prints the terminal text height on a 390 px phone for every
   terminal pane, at its widest camera, and the widest rect that stays legible. Under 11 px is a warning: zoom the
   terminal camera to a rect at most that wide, or alternate instead of stacking: a `single` terminal clip in one
   scene, then a `single` browser clip in the next (the terminal pane then gets the whole frame).
4. **Check frames.** `npm run sheet` adds a frame after each camera move; check the recording is in frame, the
   camera lands on what the narration names, and nothing private is visible.

## Web recordings (quoting a page)

When the narration gives a fact that can change (opening hours, prices, entry rules, a version), show the official
page saying it instead of stating it from memory: a `record-web` clip that scrolls to the passage and highlights it.
Rules (docs/spec.md, "Web recordings"):

- Only the official page (venue, city, operator), public, no login, no personal data on screen.
- At most 15 s of one page per clip; only the passage the narration discusses; the narration comments on the
  passage ("their own page says…, so go on a weekday morning"), it does not read the page aloud.
- The URL stays visible (burned in, and pinned by the player) and the credit line "Source: <site>, page as of <date>"
  is drawn under the frame automatically; never hide or crop either.
- Never zoom into a photo on the page; places get Commons photos (see "Photos").

1. **Write the script** in `scripts/web-recordings/<topic>.mjs` following `valencia-mercado.mjs`: `setup` opens the
   page and calls `r.dismissCookies()`; the recorded part calls `r.highlight({ text: "<exact phrase on the page>" },
   { label: "<kebab>" })` (or `r.underline`) once per passage. Copy the phrase from the page, not from memory.
2. **Record**: `npm run clip -- record-web scripts/web-recordings/<topic>.mjs --slug <slug> --name <name>`; read its
   frame sheet (blue boxes are the events). If the phrase is not found or the site blocks automation, try the other
   official page; never fall back to an unofficial one.
3. **Place** it like any clip, framing the marks by label. A web clip needs room for its credit: leave `h` unset or
   end the frame at y 1560 - 88 or above.
   ```json
   { "type": "clip", "at": "s", "layout": "single", "h": 900,
     "panes": [{ "src": "mercado-hours",
                 "camera": [{ "at": "hours", "rect": "event:opening-hours", "pad": 120 },
                            { "at": "closed", "rect": "event:closing-days", "pad": 120 }] }] }
   ```
   `pad` is the air around the mark in clip px (default 32; 80-150 keeps the heading and context in view). The mark is
   drawn at the event's `t` seconds into the recording: set `from` (and `speed`) so it is drawn by the time the camera
   arrives on its marker, or the camera lands on unmarked text.
4. **Hand-over**: list each web clip with its URL and record date; the owner re-records before publishing if it is old.
   A fact the post states but no recording backs yet: `CLIP WANTED: part N, marker [x], page <url>, passage "<text>"`.

## Photos

A `photo` element shows a free-licence photo from `content/<slug>/photos/` in a chalk-line frame, with its credit
line drawn under it automatically. Use one whenever the narration names a place or a thing that has a look (a
building, a square, a dish). Only Wikimedia Commons photos under CC0, public domain, CC BY or CC BY-SA may be used;
the tools refuse everything else, and you never download, screenshot or re-host a photo any other way.

1. **Search.** `npm run photo -- search "<place> <city>" --limit 12` prints numbered free files (licence, size,
   author, description) and writes `.superpowers/photos/search-<query>.png`. Read the PNG. Pick a sharp, well-lit
   photo at least 1600 px wide that shows what the narration says, with no faces in close-up and no watermark.
   Prefer CC0, public domain and CC BY over CC BY-SA when they are equally good. Try other words (the local name,
   "at night", "aerial") if nothing fits.
2. **Import.** `npm run photo -- import "File:<exact title from the list>" --slug <slug> --name <kebab-name>
   [--desc "<one line: what it shows>"]`. It writes `<name>.webp`, `.jpg` and `.json` (licence, author, source page).
   Write `--desc` when the Commons description is vague: follow-ups pick library photos by this line.
3. **Place.** Usually the photo is the scene's top half with text below it:
   ```json
   { "type": "photo", "at": "s", "src": "arts-sciences",
     "camera": [{ "at": "roof", "rect": [1000, 200, 1000, 667], "dur": 4 }] }
   ```
   - Without `x`, `y`, `w`, `h` the frame takes the photo's shape at full width from y 60 (a 3:2 photo is 960 × 640,
     ending at y 700, its credit under it to about y 790); put text from about y 860. `w` alone shrinks it, keeping
     its shape; `w` and `h` together crop it to that frame.
   - Never draw on the photo or in the 88 px under it, which hold the credit. Never remove or shorten the credit
     yourself; if validation says it needs more than two lines, widen the frame.
   - `camera`: `rect` in photo pixels (the JSON's `width` × `height`); from its marker the view eases to it over
     `dur` seconds (default 0.9). A slow `dur` 3-8 on a wide-to-detail rect is the Ken Burns move; one or two per
     photo is enough. The view always fills the frame, so a rect with another shape than the frame is cropped to it.
4. **Check frames.** `npm run sheet` adds a frame after each camera move: the detail the narration names is in view
   and the credit is readable under the photo.
5. **Hand-over.** List the photos used with their credit lines. Follow-ups can show any photo in the library, so a
   few extra good photos of places the post mentions are worth importing.

Maps do not exist yet. If a map would explain better than a photo or a drawing, add
`MAP WANTED: part N, marker [x], what the map shows` to the owner hand-over and draw the scene meanwhile.

## Common mistakes

| Mistake | Fix |
|---|---|
| A clip `rect` copied from a guess | read the clip's frame sheet; rects are clip pixels from its grid |
| Opening hours or prices stated from memory | quote the official page with a web recording and comment on it |
| Zooming into a photo on a recorded web page | frame the marked text; photos come from Commons |
| A photo found on a website, a blog or Google Images | only `npm run photo` from Wikimedia Commons; it checks the licence |
| A drawn box naming a building or a place | import a photo of it and place it |
| Text over the photo or its credit line | text starts below the credit (photo bottom + 88 px) |
| A fact from memory or a background file ("Node 20", "Docker") | only what the grounding sources say; thread:check names the term |
| `[warmly]` in square brackets | that is a marker; tags use `<warmly>` |
| A marker used by no scene or element, or a scene on an unknown marker | every scene `at` is a narration marker; validation lists known markers |
| Question without `[pauseN]` right after the `?` | `...use sudo? [pause1]Because...` |
| ✓ or list item on `at: "s"` | put it on the marker of the word that names it |
| Part over 60 s | cut sentences, or move the idea to its own part |
| Voicing before the owner approved, or without reporting `--dry` first | step 7 and step 8 are gates |
