import { mkdirSync, mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer, type Plugin } from "vite";
import { CAMERA_MOVE } from "../src/scene/clip";
import type { TimedPart } from "../src/scene/types";
import type { FakeTts } from "../src/tts/fake";
import { buildThread } from "./build-thread";
import { DEFAULT_SLUG, contentPaths, paceTts } from "./thread-check";

export type Keyframe = { t: number; label: string };

/** Seconds before a window closes at which every element of it has faded in. */
const SETTLED = 0.35;

/**
 * Moments worth looking at in a part: just before each set of elements disappears (a scene fully built),
 * the held frame at every question pause, and the last frame. Times closer than half a second collapse.
 */
export function keyframes(part: Pick<TimedPart, "durationSec" | "pauses" | "elements">): Keyframe[] {
  const dur = part.durationSec;
  const raw: Keyframe[] = [];
  for (const end of new Set(part.elements.map((e) => Math.min(e.t1, dur))))
    raw.push({ t: end - SETTLED, label: "built" });
  // A recording or photo is worth a look once each camera move has settled.
  for (const e of part.elements) {
    const keys: { t0: number; dur?: number }[] =
      e.type === "clip" ? e.panes.flatMap((p) => p.camera) : e.type === "photo" ? e.camera : [];
    for (const k of keys) {
      const move = k.dur ?? CAMERA_MOVE;
      if (k.t0 + move < e.t1) raw.push({ t: Math.min(k.t0 + move + 0.1, dur), label: "camera" });
    }
  }
  for (const p of part.pauses) raw.push({ t: p - 0.02, label: "pause" });
  raw.push({ t: dur - SETTLED, label: "end" });
  const out: Keyframe[] = [];
  for (const k of raw.filter((k) => k.t > 0).sort((a, b) => a.t - b.t)) {
    const prev = out[out.length - 1];
    if (prev && k.t - prev.t < 0.5) {
      if (k.label === "pause") out[out.length - 1] = { t: Math.round(k.t * 100) / 100, label: k.label }; // the pause frame is the one that must be checked
      continue;
    }
    out.push({ t: Math.round(k.t * 100) / 100, label: k.label });
  }
  return out;
}

const TYPES: Record<string, string> = {
  json: "application/json",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/** Serves a feed built into `dir` as the player's /api/feed and /feed/* (public/feed is left alone), with byte ranges for video. */
function feedFrom(dir: string): Plugin {
  return {
    name: "agu-sheet-feed",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent((req.url ?? "").split("?")[0] as string);
        const rel = url === "/api/feed" ? "feed.json" : url.startsWith("/feed/") ? normalize(url.slice(6)) : undefined;
        if (!rel || rel.startsWith("..") || !existsSync(join(dir, rel)) || !statSync(join(dir, rel)).isFile())
          return next();
        const body = readFileSync(join(dir, rel));
        res.setHeader("Content-Type", TYPES[rel.split(".").pop() ?? ""] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Accept-Ranges", "bytes");
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
        if (!m) return res.end(body);
        const start = m[1] ? Number(m[1]) : Math.max(0, body.length - Number(m[2]));
        const end = m[1] && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${body.length}`);
        res.end(body.subarray(start, end + 1));
      });
    },
  };
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * `npm run sheet -- --slug <slug> [--thread path/thread.json] [--out dir] [--port n]`: builds the thread with the fake voice, opens the Vite
 * player headless and writes one PNG contact sheet per part (`<out>/part-N.png`) with the frames from `keyframes`.
 * Port: --port, else AGU_SHEET_PORT, else 5193; Vite moves to the next free port if it is taken.
 */
export async function main(root: string, argv = process.argv.slice(2)) {
  const slug = arg(argv, "--slug") ?? DEFAULT_SLUG;
  // --thread previews a thread.json outside content/ (its clips/ and photos/ next to it), e.g. a scratch recording.
  const thread = arg(argv, "--thread")
    ? resolve(process.env.INIT_CWD ?? process.cwd(), arg(argv, "--thread")!)
    : contentPaths(root, slug).thread;
  const out = arg(argv, "--out") ?? join(root, ".superpowers/sheets", slug);
  const port = Number(arg(argv, "--port") ?? process.env.AGU_SHEET_PORT) || 5193;
  let tts: FakeTts;
  try {
    tts = paceTts(dirname(thread));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
    return;
  }
  const feedDir = mkdtempSync(join(tmpdir(), "agu-sheet-"));
  const feed = await buildThread({ threadPath: thread, outDir: feedDir, tts });
  mkdirSync(out, { recursive: true });

  const server = await createServer({
    root,
    configFile: false,
    logLevel: "error",
    plugins: [feedFrom(feedDir)],
    server: { port, host: "127.0.0.1" },
  });
  await server.listen();
  const base = server.resolvedUrls?.local[0] ?? `http://127.0.0.1:${port}/`;
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    page.on("pageerror", (e) => console.error(`player error: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && console.error(`player console: ${m.text()}`));
    await page.goto(`${base}?poll=600000`);
    await page.waitForFunction(() => (window as unknown as { __agu?: { parts(): unknown[] } }).__agu?.parts().length);
    const written: string[] = [];
    for (const part of feed.parts) {
      const frames: { src: string; k: Keyframe; caption: string }[] = [];
      for (const k of keyframes(part)) {
        const src = await page.evaluate(
          async ([n, t]) => {
            const agu = (
              window as unknown as { __agu: { seek(n: number, t: number): void; clipsSettled(): Promise<void> } }
            ).__agu;
            agu.seek(n!, t!);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            await agu.clipsSettled(); // recordings seek asynchronously
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            return document.querySelector<HTMLCanvasElement>(`.part[data-n="${n}"] canvas`)!.toDataURL("image/png");
          },
          [part.n, k.t] as const,
        );
        const caption = part.captions
          .filter((c) => c.t0 <= k.t && k.t < c.t1 + 1.5)
          .map((c) => c.text)
          .slice(-8)
          .join(" ");
        frames.push({ src, k, caption });
      }
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:24px;background:#000;color:#ECEAE3;font:14px system-ui}
        h1{font-size:18px;margin:0 0 16px} .grid{display:grid;grid-template-columns:repeat(3,324px);gap:16px}
        figure{margin:0} img{width:324px;height:576px;display:block;outline:1px solid #2B2C2D}
        figcaption{margin-top:6px;color:#8F8E88;line-height:1.3} b{color:#E8CB6A}</style>
        <h1>${esc(slug)} · part ${part.n}: ${esc(part.title)} · ${part.durationSec.toFixed(1)} s (fake voice)</h1>
        <div class="grid">${frames
          .map(
            (f) =>
              `<figure><img src="${f.src}"><figcaption><b>${f.k.t.toFixed(2)} s ${f.k.label}</b><br>${esc(f.caption)}</figcaption></figure>`,
          )
          .join("")}</div>`;
      const sheet = await browser.newPage({ viewport: { width: 3 * 324 + 2 * 16 + 48, height: 600 } });
      await sheet.setContent(html);
      const file = join(out, `part-${part.n}.png`);
      await sheet.screenshot({ path: file, fullPage: true });
      await sheet.close();
      written.push(`${file} (${frames.length} frames)`);
    }
    console.log(written.join("\n"));
  } finally {
    await browser.close();
    await server.close();
  }
}
