import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WEB_CLIP_MAX_SECONDS, type ClipLibrary, type ClipMeta, type WebSource } from "../src/scene/clip";
import { contentPaths } from "./thread-check";
import { plainNameError } from "./plain-name";
import {
  COOKIE_ACCEPT,
  COOKIE_ACCEPT_SELECTORS,
  COOKIE_REJECT,
  COOKIE_REJECT_SELECTORS,
  URL_STRIP,
  WEB_MARKS_SCRIPT,
  urlSegments,
  urlStripHtml,
} from "./web-marks";

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KINDS = ["terminal", "browser", "other"] as const;
/** Wider recordings are scaled down; 1920 keeps terminal text sharp at a 2x camera zoom on a phone. */
export const MAX_WIDTH = 1920;
export const FPS = 30;

// ---- library ------------------------------------------------------------------------------------

/** Reads content/<slug>/clips/*.json; a recording whose files are missing is an error, not a clip. */
export function loadClips(dir: string): { clips: ClipLibrary; errors: string[] } {
  const clips: ClipLibrary = {};
  const errors: string[] = [];
  if (!existsSync(dir)) return { clips, errors };
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const name = f.slice(0, -5);
    let meta: ClipMeta;
    try {
      meta = JSON.parse(readFileSync(join(dir, f), "utf8")) as ClipMeta;
    } catch (e) {
      errors.push(`clips/${f}: ${(e as Error).message}`);
      continue;
    }
    const bad = plainNameError(meta, `clips/${f}`, ["mp4", "webm", "poster"]);
    const missing = [meta.mp4, meta.webm, meta.poster]
      .filter((x): x is string => x !== undefined)
      .filter((x) => !existsSync(join(dir, x)));
    if (meta.name !== name) errors.push(`clips/${f}: name ${JSON.stringify(meta.name)} does not match the file name`);
    else if (!meta.mp4 || !meta.poster) errors.push(`clips/${f}: needs mp4 and poster`);
    else if (bad) errors.push(bad);
    else if (missing.length) errors.push(`clips/${f}: missing ${missing.join(", ")}; re-run npm run clip`);
    else clips[name] = meta;
  }
  return { clips, errors };
}

// ---- ffmpeg -------------------------------------------------------------------------------------

/** System ffmpeg, else the imageio-ffmpeg binary through uv (as the shorts skill does). */
export function ffmpegBin(): string {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return "ffmpeg";
  } catch {
    const out = execFileSync(
      "uv",
      [
        "run",
        "-q",
        "--no-project",
        "--with",
        "imageio-ffmpeg",
        "python",
        "-c",
        "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())",
      ],
      { encoding: "utf8" },
    );
    return out.trim();
  }
}

function ff(bin: string, args: string[]): string {
  try {
    return execFileSync(bin, ["-hide_banner", "-y", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 << 20,
    });
  } catch (e) {
    const err = e as { stderr?: string };
    throw new Error(`ffmpeg failed: ${(err.stderr ?? String(e)).split("\n").slice(-8).join("\n")}`);
  }
}

/** Size, duration and whether an audio stream is present, from ffmpeg's own report (works without ffprobe). */
export function probe(bin: string, file: string): { width: number; height: number; duration: number; audio: boolean } {
  let text = "";
  try {
    execFileSync(bin, ["-hide_banner", "-i", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    text = (e as { stderr?: string }).stderr ?? ""; // ffmpeg -i without an output exits 1 after printing the report
  }
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const v = /Video: .*?(\d{2,5})x(\d{2,5})/.exec(text);
  if (!d || !v) throw new Error(`cannot read the size and duration of ${file}`);
  return {
    width: Number(v[1]),
    height: Number(v[2]),
    duration: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]),
    audio: /^\s*Stream\b.*\bAudio:/m.test(text),
  };
}

export type EncodeOptions = {
  /** A video file, or an ffconcat list of frames (record-web). */
  input: string;
  concat?: boolean;
  outDir: string;
  name: string;
  kind: ClipMeta["kind"];
  crop?: [number, number, number, number];
  trim?: [number, number];
  fontPx?: number;
  webm?: boolean;
  maxWidth?: number;
  source?: string;
  /** Keep the recording's own audio on the mp4 (a talking-head take). Screen recordings omit it and stay silent. */
  audio?: boolean;
  /** record-web: address strips (PNG, `height` input px) laid over a band added above the frames, each from `from` s. */
  urlStrip?: { height: number; strips: { png: string; from: number }[] };
};

/** An ffmpeg filter graph: pad a band on top of input 0 and lay strip input i+1 over it from its time on. Pure. */
export function stripGraph(height: number, strips: { from: number }[], tail: string[]): string {
  const g = [`[0:v]pad=iw:ih+${height}:0:${height}:color=0x101112[s0]`];
  strips.forEach((st, i) => {
    const next = strips[i + 1];
    const when = next ? `between(t,${st.from},${next.from})` : `gte(t,${st.from})`;
    g.push(`[s${i}][${i + 1}:v]overlay=0:0:enable='${when}'[s${i + 1}]`);
  });
  g.push(`[s${strips.length}]${tail.join(",")}[v]`);
  return g.join(";");
}

/** Encodes `<name>.mp4` (H.264, plays on iOS), `<name>.webm` (VP9), `<name>.jpg` (first frame) and `<name>.json`. */
export function encodeClip(o: EncodeOptions, bin = ffmpegBin()): ClipMeta {
  mkdirSync(o.outDir, { recursive: true });
  const filters: string[] = [];
  if (o.crop) filters.push(`crop=${o.crop[2]}:${o.crop[3]}:${o.crop[0]}:${o.crop[1]}`);
  const maxW = o.maxWidth ?? MAX_WIDTH;
  // Tagged BT.709 limited range, so browsers convert the board's near-black the same way the source had it.
  filters.push(
    `scale='trunc(min(iw,${maxW})/2)*2':-2:flags=lanczos:out_color_matrix=bt709:out_range=tv`,
    `fps=${FPS}`,
    "format=yuv420p",
  );
  const color = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
  const input = [
    ...(o.trim ? ["-ss", String(o.trim[0]), "-to", String(o.trim[1])] : []),
    ...(o.concat ? ["-f", "concat", "-safe", "0"] : []),
    "-i",
    o.input,
  ];
  if (o.audio && (o.concat || o.urlStrip)) throw new Error("only a plain video file can keep its audio");
  if (o.audio && !probe(bin, o.input).audio) {
    throw new Error(`${o.input} has no audio track; record with a microphone or drop --audio`);
  }
  const mp4 = `${o.name}.mp4`;
  const webm = `${o.name}.webm`;
  const poster = `${o.name}.jpg`;
  // AAC on the mp4 only. The webm is a silent picture fallback; the player mutes every video and plays an extract.
  const audioArgs = o.audio ? ["-c:a", "aac", "-b:a", "128k", "-ac", "1", "-shortest"] : ["-an"];
  const graph = o.urlStrip?.strips.length
    ? [
        ...o.urlStrip.strips.flatMap((st) => ["-i", st.png]),
        "-filter_complex",
        stripGraph(o.urlStrip.height, o.urlStrip.strips, filters),
        "-map",
        "[v]",
      ]
    : ["-vf", filters.join(",")];
  ff(bin, [
    ...input,
    ...graph,
    ...audioArgs,
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "23",
    "-profile:v",
    "high",
    ...color,
    "-movflags",
    "+faststart",
    join(o.outDir, mp4),
  ]);
  if (o.webm !== false) {
    ff(bin, [
      "-i",
      join(o.outDir, mp4),
      "-an",
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "33",
      "-b:v",
      "0",
      "-row-mt",
      "1",
      "-deadline",
      "good",
      "-cpu-used",
      "4",
      ...color,
      join(o.outDir, webm),
    ]);
  } else rmSync(join(o.outDir, webm), { force: true });
  ff(bin, ["-i", join(o.outDir, mp4), "-frames:v", "1", "-q:v", "3", join(o.outDir, poster)]);
  const p = probe(bin, join(o.outDir, mp4));
  const meta: ClipMeta = {
    name: o.name,
    kind: o.kind,
    width: p.width,
    height: p.height,
    duration: Math.round(p.duration * 100) / 100,
    fps: FPS,
    mp4,
    ...(o.webm !== false ? { webm } : {}),
    poster,
    ...(o.fontPx !== undefined ? { fontPx: o.fontPx } : {}),
    ...(o.source ? { source: o.source } : {}),
    ...(o.audio ? { audio: true } : {}),
  };
  writeFileSync(join(o.outDir, `${o.name}.json`), JSON.stringify(meta, null, 2) + "\n");
  return meta;
}

// ---- frame sheet --------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** One frame per second with a grid in clip pixels (and record-web event boxes), 12 frames per PNG. */
export async function clipSheet(meta: ClipMeta, clipDir: string, outDir: string, bin = ffmpegBin()): Promise<string[]> {
  const tmp = mkdtempSync(join(tmpdir(), "agu-clip-sheet-"));
  ff(bin, ["-i", join(clipDir, meta.mp4), "-vf", "fps=1,scale=640:-2", "-q:v", "4", join(tmp, "%04d.jpg")]);
  const frames = readdirSync(tmp)
    .filter((f) => f.endsWith(".jpg"))
    .sort();
  const W = 480;
  const H = Math.round((W * meta.height) / meta.width);
  const k = W / meta.width;
  const step = [100, 200, 250, 500, 1000].find((s) => meta.width / s <= 8) ?? 1000;
  const grid: string[] = [];
  for (let x = step; x < meta.width; x += step)
    grid.push(
      `<i style="left:${x * k}px;top:0;width:1px;height:100%"></i><b style="left:${x * k + 2}px;top:1px">${x}</b>`,
    );
  for (let y = step; y < meta.height; y += step)
    grid.push(
      `<i style="top:${y * k}px;left:0;height:1px;width:100%"></i><b style="top:${y * k + 1}px;left:2px">${y}</b>`,
    );
  const { chromium } = await import("@playwright/test");
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 3 * W + 2 * 16 + 48, height: 400 } });
    for (let p = 0; p * 12 < frames.length; p++) {
      const cells = frames.slice(p * 12, p * 12 + 12).map((f, i) => {
        const sec = p * 12 + i;
        const events = (meta.events ?? []).filter((e) => e.rect && e.t >= sec - 0.5 && e.t < sec + 0.5);
        const boxes = events.map((e) => {
          const [x, y, w, h] = e.rect!;
          return `<s style="left:${x * k}px;top:${y * k}px;width:${w * k}px;height:${h * k}px"><u>${esc(e.label)}</u></s>`;
        });
        const src = `data:image/jpeg;base64,${readFileSync(join(tmp, f)).toString("base64")}`;
        return `<figure><div class="f"><img src="${src}">${grid.join("")}${boxes.join("")}</div><figcaption>${sec} s</figcaption></figure>`;
      });
      await page.setContent(`<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:24px;background:#000;color:#ECEAE3;font:13px system-ui}
        h1{font-size:16px;margin:0 0 12px} .grid{display:grid;grid-template-columns:repeat(3,${W}px);gap:16px}
        figure{margin:0} .f{position:relative;width:${W}px;height:${H}px;overflow:hidden;outline:1px solid #2B2C2D}
        img{width:${W}px;height:${H}px;display:block} i{position:absolute;background:rgba(232,203,106,.45)}
        b{position:absolute;font:600 10px ui-monospace,monospace;color:#E8CB6A;text-shadow:0 0 2px #000}
        s{position:absolute;outline:2px solid #8EBBE3;text-decoration:none} u{position:absolute;top:-14px;left:0;font:600 11px system-ui;color:#8EBBE3;text-decoration:none;background:#000}
        figcaption{margin-top:4px;color:#8F8E88}</style>
        <h1>${esc(meta.name)} · ${meta.width}x${meta.height} · ${meta.duration} s · grid every ${step} clip px${meta.fontPx ? ` · text ${meta.fontPx} px` : ""}</h1>
        <div class="grid">${cells.join("")}</div>`);
      const file = join(outDir, `${meta.name}-sheet-${p + 1}.png`);
      await page.screenshot({ path: file, fullPage: true });
      written.push(file);
    }
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  return written;
}

// ---- record-web ---------------------------------------------------------------------------------

type Box = { x: number; y: number; width: number; height: number } | null;
type Locator = import("@playwright/test").Locator;
/** A locator, or an exact phrase on the page (`nth` visible match, default the first). */
export type WebTarget = Locator | { text: string; nth?: number };
/** What a record-web script gets: the page plus helpers that move a visible cursor and log camera targets. */
export type Recorder = {
  page: import("@playwright/test").Page;
  wait(ms: number): Promise<void>;
  /** Log a camera target: the element's box now. Call it after the element is on screen. Labels are unique. */
  ev(label: string, loc?: Locator): Promise<void>;
  glide(x: number, y: number, ms?: number): Promise<void>;
  to(loc: Locator, label?: string): Promise<void>;
  click(loc: Locator, label?: string): Promise<void>;
  /** Smooth-scroll an element to the middle, e.g. after it expanded below the fold. */
  center(loc: Locator): Promise<void>;
  /** Ease the page so the target sits a little above the middle of the viewport. */
  scrollTo(target: WebTarget): Promise<void>;
  /**
   * Scroll to the target, then draw a chalk-yellow marker over exactly its text (an overlay, the page is untouched)
   * and log an event with the text's box: `label` (default: the phrase in kebab-case) is the camera's `event:<label>`.
   */
  highlight(target: WebTarget, opts?: { label?: string; ms?: number }): Promise<void>;
  /** As `highlight`, with a hand-drawn chalk underline. */
  underline(target: WebTarget, opts?: { label?: string; ms?: number }): Promise<void>;
  /** Best effort: closes a cookie banner, preferring reject / only necessary. Returns the button text it clicked. */
  dismissCookies(): Promise<string | null>;
};

const isLocator = (t: WebTarget): t is Locator => typeof (t as Locator).evaluate === "function";

/** A camera label from a phrase: lower-case words joined by "-", at most 5 words. */
export function labelOf(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .match(/[a-z0-9]+/g)
      ?.slice(0, 5)
      .join("-") || "mark"
  );
}

/** Clicks the first visible cookie button in any frame: known reject buttons, reject texts, then accept ones. */
export async function dismissCookies(page: import("@playwright/test").Page): Promise<string | null> {
  const tries: ((f: import("@playwright/test").Frame) => Locator)[] = [
    ...COOKIE_REJECT_SELECTORS.map((sel) => (f: import("@playwright/test").Frame) => f.locator(sel)),
    (f) => f.getByRole("button", { name: COOKIE_REJECT }),
    (f) => f.getByRole("link", { name: COOKIE_REJECT }),
    ...COOKIE_ACCEPT_SELECTORS.map((sel) => (f: import("@playwright/test").Frame) => f.locator(sel)),
    (f) => f.getByRole("button", { name: COOKIE_ACCEPT }),
  ];
  for (const make of tries) {
    for (const frame of page.frames()) {
      const loc = make(frame);
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < n; i++) {
        const b = loc.nth(i);
        if (!(await b.isVisible().catch(() => false))) continue;
        const name = (
          (await b.innerText().catch(() => "")) ||
          (await b.getAttribute("aria-label").catch(() => "")) ||
          ""
        ).trim();
        try {
          // Some consent managers reload the page after a choice: wait for that load too.
          const nav = page
            .waitForEvent("framenavigated", { predicate: (fr) => fr === page.mainFrame(), timeout: 2500 })
            .catch(() => null);
          await b.click({ timeout: 2000 });
          if (await nav) await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => {});
          await page.waitForTimeout(700);
          return name || "(button)";
        } catch {
          // covered or detached: try the next one
        }
      }
    }
  }
  return null;
}

const CURSOR = () =>
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    Object.assign(c.style, {
      position: "fixed",
      left: "-50px",
      top: "-50px",
      width: "24px",
      height: "24px",
      marginLeft: "-12px",
      marginTop: "-12px",
      borderRadius: "50%",
      background: "rgba(255,255,255,.28)",
      border: "2.5px solid #fff",
      zIndex: "2147483647",
      pointerEvents: "none",
      transition: "transform .12s",
    });
    document.documentElement.appendChild(c);
    addEventListener(
      "mousemove",
      (e) => {
        c.style.left = `${e.clientX}px`;
        c.style.top = `${e.clientY}px`;
      },
      true,
    );
    addEventListener(
      "mousedown",
      () => {
        c.style.transform = "scale(.65)";
      },
      true,
    );
    addEventListener(
      "mouseup",
      () => {
        c.style.transform = "scale(1)";
      },
      true,
    );
  });

export type RecordOptions = {
  script: string;
  viewport?: { width: number; height: number };
  dsf?: number;
  framesDir: string;
  mobile?: boolean;
};
/** Mobile recordings: an iPhone-sized touch viewport. */
export const MOBILE_VIEWPORT = { width: 390, height: 844 };
const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/**
 * Runs a script (`export default async (r) => {...}`, optional `export async function setup(r)` before recording) in
 * Chromium at device-pixel resolution with a CDP screencast. Writes JPEG frames and returns their times and the events.
 */
export async function recordWeb(o: RecordOptions) {
  const viewport = o.viewport ?? (o.mobile ? MOBILE_VIEWPORT : { width: 1280, height: 800 });
  const dsf = o.dsf ?? (o.mobile ? 3 : 2);
  const mod = (await import(pathToFileURL(o.script).href)) as {
    default: (r: Recorder) => Promise<void>;
    setup?: (r: Recorder) => Promise<void>;
  };
  const { chromium } = await import("@playwright/test");
  // The launch flag makes the compositor (and the screencast) send device pixels, not CSS pixels.
  const browser = await chromium.launch({ args: [`--force-device-scale-factor=${dsf}`] });
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: dsf,
    ...(o.mobile ? { isMobile: true, hasTouch: true, userAgent: MOBILE_UA } : {}),
  });
  await ctx.addInitScript(CURSOR);
  await ctx.addInitScript(WEB_MARKS_SCRIPT);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  rmSync(o.framesDir, { recursive: true, force: true });
  mkdirSync(o.framesDir, { recursive: true });
  const frames: { f: string; t: number }[] = [];
  const events: { label: string; t: number; box: Box }[] = [];
  const navs: { url: string; t: number }[] = [];
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) navs.push({ url: f.url(), t: Date.now() / 1000 });
  });
  let recording = false;
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    if (recording) {
      const f = `${String(frames.length).padStart(5, "0")}.jpg`;
      writeFileSync(join(o.framesDir, f), Buffer.from(data, "base64"));
      frames.push({ f, t: metadata.timestamp ?? Date.now() / 1000 });
    }
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  const wait = (ms: number) => page.waitForTimeout(ms);
  let pos = { x: viewport.width / 2, y: viewport.height / 2 };
  const r: Recorder = {
    page,
    wait,
    async ev(label, loc) {
      if (events.some((e) => e.label === label))
        throw new Error(`event label ${JSON.stringify(label)} is used twice; labels name camera targets`);
      events.push({ label, t: Date.now() / 1000, box: loc ? await loc.boundingBox() : null });
    },
    async glide(x, y, ms = 650) {
      const n = Math.max(8, Math.round(ms / 16));
      const a = { ...pos };
      for (let i = 1; i <= n; i++) {
        const k = i / n;
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        await page.mouse.move(a.x + (x - a.x) * e, a.y + (y - a.y) * e);
        await wait(16);
      }
      pos = { x, y };
    },
    async to(loc, label) {
      await loc.scrollIntoViewIfNeeded();
      const b = await loc.boundingBox();
      if (b) await r.glide(b.x + b.width / 2, b.y + b.height / 2);
      if (label) await r.ev(label, loc);
    },
    async click(loc, label) {
      await r.to(loc, label);
      await wait(250);
      await page.mouse.down();
      await wait(90);
      await page.mouse.up();
    },
    async center(loc) {
      await loc.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" }));
      await wait(900);
    },
    async scrollTo(target) {
      await inPage(target, "scrollTo", {});
      await wait(250);
    },
    highlight: (target, opts) => mark(target, "highlight", opts),
    underline: (target, opts) => mark(target, "underline", opts),
    dismissCookies: () => dismissCookies(page),
  };
  type PageCall = "scrollTo" | "mark" | "box";
  async function inPage<T>(target: WebTarget, fn: PageCall, arg: object): Promise<T> {
    if (isLocator(target)) {
      const loc = target.first();
      await loc.waitFor({ state: "attached", timeout: 10_000 });
      return (await loc.evaluate(
        (el, a) =>
          (window as unknown as { __aguWeb: Record<string, (t: unknown, o: unknown) => unknown> }).__aguWeb[a.fn]!(
            el,
            a.arg,
          ),
        { fn, arg },
      )) as T;
    }
    const t = { text: target.text, nth: target.nth ?? 0 };
    return (await page.evaluate(
      (a) =>
        (window as unknown as { __aguWeb: Record<string, (t: unknown, o: unknown) => unknown> }).__aguWeb[a.fn]!(
          a.t,
          a.arg,
        ),
      { fn, t, arg },
    )) as T;
  }
  async function mark(target: WebTarget, kind: "highlight" | "underline", opts: { label?: string; ms?: number } = {}) {
    const label = opts.label ?? (isLocator(target) ? undefined : labelOf(target.text));
    if (!label) throw new Error(`r.${kind}(locator) needs { label }`);
    if (events.some((e) => e.label === label))
      throw new Error(`event label ${JSON.stringify(label)} is used twice; pass a distinct { label }`);
    await r.scrollTo(target);
    const t = Date.now() / 1000;
    const res = await inPage<{ box: NonNullable<Box>; ms: number }>(target, "mark", {
      kind,
      ...(opts.ms ? { ms: opts.ms } : {}),
    });
    events.push({ label, t, box: res.box });
    // The cursor follows the pen and rests just after the passage, off the text.
    const end = { x: Math.min(viewport.width - 16, res.box.x + res.box.width + 22), y: res.box.y + res.box.height / 2 };
    await r.glide(end.x, end.y, Math.max(300, res.ms));
    await wait(500);
    const after = await inPage<NonNullable<Box>>(target, "box", {});
    if (Math.abs(after.y - res.box.y) > 8 || Math.abs(after.x - res.box.x) > 8) {
      console.warn(
        `warning: the page moved after "${label}" was marked (${Math.round(after.y - res.box.y)} px); its camera box may be off. Scroll the page once in setup so lazy content and sticky headers settle.`,
      );
    }
  }
  let first = "";
  const strips: { url: string; from: number; png: string }[] = [];
  try {
    if (mod.setup) await mod.setup(r);
    first = page.url();
    recording = true;
    const navFrom = navs.length;
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 90,
      maxWidth: viewport.width * dsf,
      maxHeight: viewport.height * dsf,
    });
    await page.mouse.move(pos.x + 1, pos.y);
    await wait(700);
    await mod.default(r);
    await wait(900);
    await cdp.send("Page.stopScreencast");
    recording = false;
    if (frames.length === 0) throw new Error("the screencast sent no frames");
    // The address strip for each URL shown, rendered by the same browser at the same scale.
    const strip = await ctx.newPage();
    await strip.setViewportSize({ width: viewport.width, height: URL_STRIP });
    for (const seg of urlSegments(navs.slice(navFrom), first, frames[0]!.t)) {
      await strip.setContent(urlStripHtml(seg.url));
      const png = join(o.framesDir, `strip-${strips.length}.png`);
      await strip.screenshot({ path: png });
      strips.push({ ...seg, png });
    }
  } finally {
    await browser.close();
  }
  const url = strips[strips.length - 1]?.url ?? first;
  return { frames, events, dsf, viewport, strips, url };
}

/** Where a recorded page came from, for the clip JSON (`web`) and its credit line. */
export function webSource(
  url: string,
  urlBar: number,
  viewport: { width: number; height: number },
  mobile: boolean,
  now = new Date(),
): WebSource {
  let site = url;
  try {
    site = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    // keep the raw text
  }
  const p2 = (n: number) => String(n).padStart(2, "0");
  const recorded = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
  return {
    url,
    site,
    recorded,
    urlBar,
    viewport: `${viewport.width}x${viewport.height}`,
    ...(mobile ? { mobile: true } : {}),
  };
}

/**
 * record-web end to end: runs the script, lays the URL strip over the frames, encodes the clip and writes its JSON
 * with the events (clip px, below the strip) and `web` (URL, site, record date). Warns about long or multi-site clips.
 */
export async function recordWebClip(
  o: Omit<EncodeOptions, "input" | "concat" | "urlStrip" | "source"> & {
    script: string;
    viewport: { width: number; height: number };
    dsf: number;
    mobile?: boolean;
  },
  bin = ffmpegBin(),
): Promise<ClipMeta> {
  const framesDir = mkdtempSync(join(tmpdir(), "agu-rec-"));
  try {
    const rec = await recordWeb({ script: o.script, viewport: o.viewport, dsf: o.dsf, framesDir, mobile: o.mobile });
    const list = join(framesDir, "frames.ffconcat");
    writeFileSync(list, concatList(framesDir, rec.frames));
    const { script, viewport, dsf, mobile, ...enc } = o;
    const meta = encodeClip(
      {
        ...enc,
        input: list,
        concat: true,
        source: basename(script),
        urlStrip: { height: URL_STRIP * dsf, strips: rec.strips },
      },
      bin,
    );
    const scale = meta.width / viewport.width;
    meta.events = clipEvents(rec.events, rec.frames[0]!.t, scale, URL_STRIP);
    meta.web = webSource(rec.url, Math.round(URL_STRIP * scale), viewport, Boolean(mobile));
    writeFileSync(join(o.outDir, `${o.name}.json`), JSON.stringify(meta, null, 2) + "\n");
    const hosts = new Set(
      rec.strips.map((st) => {
        try {
          return new URL(st.url).host;
        } catch {
          return st.url;
        }
      }),
    );
    if (hosts.size > 1)
      console.warn(
        `warning: the recording shows ${hosts.size} sites (${[...hosts].join(", ")}); a web clip quotes one page`,
      );
    if (meta.duration > WEB_CLIP_MAX_SECONDS)
      console.warn(
        `warning: ${meta.duration} s; a web clip quotes at most ${WEB_CLIP_MAX_SECONDS} s of a page, shorten the script`,
      );
    return meta;
  } finally {
    rmSync(framesDir, { recursive: true, force: true });
  }
}

/** An ffconcat list that holds each frame until the next one arrived (the screencast only sends changes). */
export function concatList(dir: string, frames: { f: string; t: number }[], tail = 0.9): string {
  const lines = ["ffconcat version 1.0"];
  frames.forEach((fr, i) => {
    const next = frames[i + 1];
    lines.push(`file '${join(dir, fr.f)}'`, `duration ${Math.max(0.001, next ? next.t - fr.t : tail).toFixed(3)}`);
  });
  lines.push(`file '${join(dir, frames[frames.length - 1]!.f)}'`); // the demuxer drops the last duration otherwise
  return lines.join("\n") + "\n";
}

/**
 * Event boxes from CSS px (viewport) to clip px, times from epoch seconds to seconds into the clip. `top` is the CSS px
 * the URL strip adds above the page.
 */
export function clipEvents(
  events: { label: string; t: number; box: Box }[],
  t0: number,
  scale: number,
  top = 0,
): NonNullable<ClipMeta["events"]> {
  return events.map((e) => ({
    label: e.label,
    t: Math.round((e.t - t0) * 100) / 100,
    rect: e.box
      ? ([e.box.x, e.box.y + top, e.box.width, e.box.height].map((v) => Math.round(v * scale)) as [
          number,
          number,
          number,
          number,
        ])
      : null,
  }));
}

// ---- CLI ----------------------------------------------------------------------------------------

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function nums(v: string | undefined, n: number, what: string): number[] | undefined {
  if (v === undefined) return undefined;
  const xs = v.split(",").map(Number);
  if (xs.length !== n || xs.some((x) => !Number.isFinite(x) || x < 0))
    throw new Error(`${what} must be ${n} comma-separated numbers`);
  return xs;
}

const USAGE = `usage:
  npm run clip -- import <file.mov|mp4> --slug <slug> --name <name> [--kind terminal|browser|other] [--font-px <n>]
                 [--crop x,y,w,h] [--trim start,end] [--audio] [--no-webm] [--max-width ${MAX_WIDTH}]
  npm run clip -- record-web <script.mjs> --slug <slug> --name <name> [--viewport 1280x800] [--dsf 2] [--mobile]
  npm run clip -- sheet --slug <slug> --name <name>
  (--dir <folder> instead of --slug writes the clip and its frame sheets to that folder)`;

/** `npm run clip -- import|record-web|sheet ...`; see USAGE and docs/recording-a-clip.md. */
export async function main(root: string, argv = process.argv.slice(2)) {
  try {
    await run(root, argv);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
  }
}

async function run(root: string, argv: string[]) {
  const [cmd, file] = argv;
  const slug = arg(argv, "--slug");
  const name = arg(argv, "--name");
  const dirArg = arg(argv, "--dir");
  if (!cmd || !["import", "record-web", "sheet"].includes(cmd) || !(slug || dirArg) || !name) throw new Error(USAGE);
  if (!NAME.test(name)) throw new Error(`--name ${JSON.stringify(name)} must be kebab-case, such as qa-terminal`);
  // --dir writes the clip and its sheets to a scratch folder instead of content/<slug>/clips.
  const dir = dirArg ? resolve(process.env.INIT_CWD ?? process.cwd(), dirArg) : undefined;
  const clipsDir = dir ?? contentPaths(root, slug!).clips;
  const sheetDir = dir ?? join(root, ".superpowers/clips", slug!);
  const bin = ffmpegBin();
  let meta: ClipMeta;
  if (cmd === "sheet") {
    const { clips, errors } = loadClips(clipsDir);
    if (!clips[name]) throw new Error(errors.join("\n") || `no clip ${name} in ${clipsDir}`);
    meta = clips[name];
  } else {
    if (!file) throw new Error(USAGE);
    const input = isAbsolute(file) ? file : resolve(process.env.INIT_CWD ?? process.cwd(), file);
    if (!existsSync(input)) throw new Error(`no file ${input}`);
    const kind = (arg(argv, "--kind") ??
      (cmd === "record-web" ? "browser" : arg(argv, "--font-px") ? "terminal" : "other")) as ClipMeta["kind"];
    if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(", ")}`);
    const fontPx = arg(argv, "--font-px") === undefined ? undefined : Number(arg(argv, "--font-px"));
    if (fontPx !== undefined && !(fontPx > 0)) throw new Error("--font-px must be a positive number");
    const maxWidth = Number(arg(argv, "--max-width")) || MAX_WIDTH;
    const common = { outDir: clipsDir, name, kind, fontPx, maxWidth, webm: !argv.includes("--no-webm") };
    if (argv.includes("--audio") && cmd !== "import") {
      throw new Error("--audio is only for import; record-web quotes a page and stays silent");
    }
    if (cmd === "import") {
      const crop = nums(arg(argv, "--crop"), 4, "--crop") as [number, number, number, number] | undefined;
      const trim = nums(arg(argv, "--trim"), 2, "--trim") as [number, number] | undefined;
      if (trim && trim[1] <= trim[0]) throw new Error("--trim end must be after start");
      const srcSize = probe(bin, input);
      // Font px are measured on the recording; scaling it down shrinks the text by the same factor.
      const outW = Math.min(crop ? crop[2] : srcSize.width, maxWidth);
      const scaled =
        fontPx === undefined ? undefined : Math.round(((fontPx * outW) / (crop ? crop[2] : srcSize.width)) * 10) / 10;
      meta = encodeClip(
        { ...common, fontPx: scaled, input, crop, trim, source: basename(input), audio: argv.includes("--audio") },
        bin,
      );
    } else {
      const mobile = argv.includes("--mobile");
      const def = mobile ? MOBILE_VIEWPORT : { width: 1280, height: 800 };
      const [vw, vh] = (arg(argv, "--viewport") ?? `${def.width}x${def.height}`).split("x").map(Number);
      if (!vw || !vh) throw new Error("--viewport must be like 1280x800");
      const dsf = Number(arg(argv, "--dsf")) || (mobile ? 3 : 2);
      meta = await recordWebClip({ ...common, script: input, viewport: { width: vw, height: vh }, dsf, mobile }, bin);
    }
  }
  const sheets = await clipSheet(meta, clipsDir, sheetDir, bin);
  console.log(
    `${dir ? join(dir, name) : `content/${slug}/clips/${name}`}: ${meta.width}x${meta.height}, ${meta.duration} s, ${meta.kind}${meta.audio ? ", with audio" : ""}${meta.fontPx ? `, text ${meta.fontPx} px` : ""}`,
  );
  if (meta.web) console.log(`web: ${meta.web.url} (${meta.web.recorded})`);
  if (meta.events?.length) console.log(`events: ${meta.events.map((e) => `${e.label}@${e.t}s`).join(", ")}`);
  console.log(`frame sheets (1 per second, grid in clip px):\n${sheets.join("\n")}`);
}
