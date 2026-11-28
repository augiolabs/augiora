# Recording a clip

A clip is a screen recording that plays inside the blackboard frame of a part (the `clip` element). The owner records
the real Claude Code and Chrome session on their Mac; `npm run clip` turns the recording into a small video the player
can stream. Web-only recordings can also be scripted with Playwright (`record-web`, at the end).

## What to record

Claude Code running a QA test of the agu player: in a terminal, `claude --chrome` in this repo, asking it to open
<http://localhost:5180>, play part 1, pause it and type a question, then report what it saw. Record two takes at the
same time or one after the other:

- **terminal**: the Claude Code session (prompt, tool calls, the final report).
- **browser**: the Chrome window it drives (the player at localhost:5180).

One take is one action sequence of 10-60 s. Longer is fine: the import can trim, and the scene can start part-way in
(`from`) or speed it up (`speed`).

## Before you record

- **Clean Chrome profile.** Create a new profile (Chrome menu > Profiles > Add, "Guest" is not enough for the
  extension): no personal tabs, bookmarks bar hidden, not signed in to Google, only the Claude extension installed.
  Nothing personal may be visible: everything in the recording is published.
- **Terminal font ≥ 18 px** (Terminal > Settings > Profiles > Text, or iTerm2 > Profiles > Text). A dark theme close to
  the board (`#101112` background, light text) looks best inside the frame. Hide the dock and notifications
  (Do Not Disturb on).
- **Window sizes** (points, on a Retina screen the recording is 2×):
  - terminal: **1200 × 700**, about 100 columns × 30 rows at 18 px. It lands in the top pane of a stacked clip.
  - browser: **1280 × 800**, zoom 100 %, for the bottom pane or a single clip.
  - The player is vertical; for a browser clip that shows only the player, a narrow window (**600 × 1000**) fills the
    frame better.
- Set window sizes exactly with AppleScript, for example:
  `osascript -e 'tell application "Terminal" to set bounds of front window to {0, 25, 1200, 725}'`
  (use `"Google Chrome"` for Chrome).
- Start the dev servers first (`npx vite` on 5180 and the worker), so nothing is loading on camera.

## Record (macOS)

Either way gives a `.mov` on the Desktop.

- **Cmd+Shift+5** > "Record Selected Window" (click the terminal or the Chrome window) > Record. Stop with the stop
  button in the menu bar. Options > uncheck "Show Mouse Clicks" unless the clicks matter. Record each window
  separately for a stacked clip.
- **Command line**: `screencapture -v -R0,25,1200,700 ~/Desktop/terminal.mov` records that screen rectangle (points)
  until you press Ctrl+C. `-V 40` stops after 40 seconds instead.

Do a test take first and look at it: text sharp, nothing private visible, no notifications.

## Import

```bash
npm run clip -- import ~/Desktop/terminal.mov --slug <slug> --name qa-terminal --kind terminal --font-px 36 \
  [--crop x,y,w,h] [--trim start,end]
npm run clip -- import ~/Desktop/chrome.mov --slug <slug> --name qa-browser --kind browser [--crop ...] [--trim ...]
```

- `--font-px` is the terminal font size in recording pixels: the font size in points × 2 on a Retina screen (18 → 36).
  The legibility check needs it; it is scaled along with the recording.
- `--crop x,y,w,h` (recording pixels) cuts away window chrome or empty space before scaling; `--trim start,end`
  (seconds) keeps that part only.
- Recordings wider than 1920 px are scaled down to 1920 (`--max-width`), at 30 fps. A screen recording is imported without audio. A talking-head take keeps its voice: add `--audio` (AAC on the mp4, `audio: true` in the JSON). The webm stays silent. The player mutes every video; publish extracts a mono MP3 and that file is the part's sound (`speech: { "clip": "<name>" }` in the part, and `--aligner` instead of a voice). See "Talking to camera" in docs/spec.md.

It writes to `content/<slug>/clips/`:

| file | what |
|---|---|
| `<name>.mp4` | H.264, plays on iOS Safari, Safari and Chrome |
| `<name>.webm` | VP9, for browsers without H.264 (Playwright's Chromium, so frame sheets and tests); `--no-webm` skips it |
| `<name>.jpg` | the first frame, drawn while the video loads or if it cannot play |
| `<name>.json` | size, duration, kind, `fontPx`, and the files above |

and frame sheets to `.superpowers/clips/<slug>/<name>-sheet-N.png`: one frame per second with a grid in recording
pixels, for choosing camera rects. `npm run clip -- sheet --slug <slug> --name <name>` redraws them.

`npm run thread` copies the clips a thread uses to `public/feed/clips/`. Upload to R2 comes with deploy; the R2 bucket
must send `Access-Control-Allow-Origin` for the player, because the player draws the video into its canvas.

## Scripted web recordings

For a web page alone (no terminal), a Playwright script can record it with a visible cursor and log camera targets:

```js
// rec-player.mjs
export async function setup(r) {          // not recorded
  await r.page.goto("http://localhost:5180/");
  await r.wait(1500);
}
export default async function (r) {       // recorded
  await r.ev("player", r.page.locator(".part canvas").first());   // camera target: element box now
  await r.click(r.page.locator("#transport"), "pause");
  await r.wait(1500);
}
```

```bash
npm run clip -- record-web rec-player.mjs --slug <slug> --name player-web [--viewport 1280x800] [--dsf 2]
```

The page is captured at device-pixel resolution (`--dsf`). The JSON gets `events`: each label with its time in the
clip and the element's box in clip pixels, drawn on the frame sheet in blue. Use an event's rect as a camera `rect`.

## Quoting a web page (record-web)

When a part states a fact that can change (opening hours, prices, a version), show the official page instead: the
recording scrolls to the passage and marks it like a content creator would, and the source stays visible. The rules
are in docs/spec.md, "Web recordings". Worked example: `scripts/web-recordings/valencia-mercado.mjs`.

```js
// scripts/web-recordings/<topic>.mjs
export async function setup(r) {                       // not recorded
  await r.page.goto("https://www.example.org/visit", { waitUntil: "domcontentloaded" });
  await r.wait(2500);
  await r.dismissCookies();                             // best effort; prefers "Reject all" / "Only necessary"
  // optional: scroll through once so lazy images and sticky headers settle, then back to the top
}
export default async function (r) {                    // recorded: at most 15 s
  await r.underline({ text: "Opening hours" }, { label: "hours-heading" });
  await r.highlight({ text: "Monday to Saturday 07:30 - 15:00" }, { label: "opening-hours" });
  await r.wait(1500);
}
```

```bash
npm run clip -- record-web scripts/web-recordings/<topic>.mjs --slug <slug> --name <name> [--mobile] [--viewport 1280x800] [--dsf 2]
npm run clip -- record-web scripts/web-recordings/<topic>.mjs --name <name> --dir /tmp/try   # a test take outside content/
```

Helpers on `r`, besides `ev`, `glide`, `to`, `click` and `center`:

| helper | what it does |
|---|---|
| `r.highlight(target, { label?, ms? })` | scrolls the target into view (smoothly, to a little above the middle; a target already well in view stays put), then draws a hand-drawn chalk-yellow marker (#E8CB6A, 35 %) over exactly its text, line by line, and logs an event `label` with the text's box |
| `r.underline(target, { label?, ms? })` | the same with a chalk underline |
| `r.scrollTo(target)` | the smooth scroll alone |
| `r.dismissCookies()` | clicks a cookie banner's reject / only-necessary button (known consent platforms, then button texts in en, es, ca, fr, de, it), an accept button only if there is no reject; waits if the page reloads; returns the clicked text or `null` |

A `target` is a Playwright locator (`r.page.locator("dl.hours")`, then `label` is required) or `{ text, nth? }`: an
exact phrase, found in the page's text nodes even across inline tags and line breaks (whitespace between words may
be any or none, dashes and quotes match their typographic forms, then a case-insensitive retry), the `nth` visible
match. A phrase that is not on the page fails the recording with its text. The marks are an overlay layer drawn from
`Range.getClientRects()`; the page's own CSS is never changed. Labels default to the phrase in kebab-case and must be
unique: the drafting skill frames them as `rect: "event:<label>"`.

What `record-web` adds for a web page:

- **URL strip.** A dark 28 px bar with the page address (lock, host in ink, path muted, mono) is burned into the top of
  every frame, switching when the page navigates; event boxes are shifted below it. The player also pins the address
  over the pane while the camera zooms (see the spec).
- **Viewport.** Desktop 1280 × 800 at device scale 2 (2560 px wide, scaled to 1920); `--mobile` is an iPhone-sized
  touch viewport, 390 × 844 at scale 3, with a mobile user agent.
- **`web` in the clip JSON**: `url`, `site` (host without www, for the credit), `recorded` (the day, YYYY-MM-DD),
  `urlBar` (strip height in clip px), `viewport`, `mobile`. The player's credit line reads
  "Source: <site>, page as of <date>".
- **Warnings**: a take over 15 s, or one that shows more than one site; a mark whose text moved after it was drawn
  (lazy content or a sticky header shifted the page), because its camera box would be off.

Limitations: text inside iframes, canvas or images cannot be found; a page that scrolls inside a container other
than the window is scrolled, but the marks are placed for window scrolling; on a dark page the multiply-blended
marker is faint; some sites block headless Chromium or show a captcha (try the other official page).
