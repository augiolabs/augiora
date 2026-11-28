import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../scripts/build-thread";
import { ffmpegBin, recordWebClip } from "../scripts/clip";
import { FakeTts } from "../src/tts/fake";
import type { TimedElement } from "../src/scene/types";

// record-web end to end on a local page (served by route, no network): cookie banner, scroll, highlight, URL strip.
const PAGE = `<!doctype html><meta charset="utf-8"><style>
  html { scroll-behavior: smooth } body { margin: 0; background: #fff; color: #222; font: 22px/1.5 Georgia, serif; padding: 0 40px }
  #cookies { position: fixed; inset: auto 0 0 0; background: #333; color: #fff; padding: 20px }
</style>
<h1>Central Market</h1><div style="height:1200px">A long introduction.</div>
<p>Practical information: the market is open <b>Monday to Saturday</b>, 07:30 – 15:00, and closed on Sundays.</p>
<div style="height:800px"></div>
<div id="cookies">We use cookies. <button onclick="window.choice='accept';this.parentNode.remove()">Accept all</button>
<button onclick="window.choice='reject';this.parentNode.remove()">Reject all</button></div>`;

const SCRIPT = `
export async function setup(r) {
  await r.page.route("**/*", (route) => route.request().url() === "https://quoted.example/hours"
    ? route.fulfill({ contentType: "text/html", body: ${JSON.stringify(PAGE)} })
    : route.abort());
  await r.page.goto("https://quoted.example/hours");
  const clicked = await r.dismissCookies();
  const choice = await r.page.evaluate(() => window.choice);
  if (clicked !== "Reject all" || choice !== "reject") throw new Error("cookie banner: clicked " + clicked + ", choice " + choice);
}
export default async function (r) {
  await r.highlight({ text: "Monday to Saturday, 07:30 - 15:00" }, { label: "hours" });
}`;

test("record-web scrolls to a phrase, highlights it, burns in the URL and logs the camera target", async () => {
  test.setTimeout(120_000);
  const tmp = mkdtempSync(join(tmpdir(), "agu-e2e-web-"));
  try {
    const script = join(tmp, "rec.mjs");
    writeFileSync(script, SCRIPT);
    const content = join(tmp, "content");
    const bin = ffmpegBin();
    const meta = await recordWebClip(
      {
        outDir: join(content, "clips"),
        name: "hours-page",
        kind: "browser",
        webm: false,
        script,
        viewport: { width: 640, height: 400 },
        dsf: 2,
      },
      bin,
    );

    // 640x400 at dsf 2 plus the 28 px URL strip.
    expect([meta.width, meta.height]).toEqual([1280, (400 + 28) * 2]);
    expect(meta.web).toMatchObject({
      url: "https://quoted.example/hours",
      site: "quoted.example",
      urlBar: 56,
      viewport: "640x400",
    });
    expect(meta.web!.recorded).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const ev = meta.events!.find((e) => e.label === "hours")!;
    const [x, y, w, h] = ev.rect!;
    expect(y).toBeGreaterThan(56);
    expect(y + h).toBeLessThan(meta.height);
    expect(w).toBeGreaterThan(300);
    expect(ev.t).toBeGreaterThan(0);
    expect(ev.t).toBeLessThan(meta.duration);

    // The last frame: a dark URL strip on top, chalk-yellow marker pixels over the phrase.
    const raw = execFileSync(
      bin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-sseof",
        "-0.3",
        "-i",
        join(content, "clips", "hours-page.mp4"),
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ],
      { maxBuffer: 64 << 20 },
    );
    const px = (i: number, j: number): [number, number, number] => [
      raw[(j * meta.width + i) * 3]!,
      raw[(j * meta.width + i) * 3 + 1]!,
      raw[(j * meta.width + i) * 3 + 2]!,
    ];
    let dark = 0;
    for (let i = 0; i < meta.width; i += 8) if (Math.max(...px(i, 8)) < 60) dark++;
    expect(dark / (meta.width / 8)).toBeGreaterThan(0.6);
    let yellow = 0;
    for (let j = y; j < y + h; j += 2)
      for (let i = x; i < x + w; i += 2) {
        const [r, g, b] = px(i, j);
        if (r > 200 && g > 180 && b < 190 && r - b > 30) yellow++;
      }
    expect(yellow).toBeGreaterThan(200);

    // A thread frames the event by label: resolved to clip px, with the URL and the dated credit.
    writeFileSync(
      join(content, "thread.json"),
      JSON.stringify([
        {
          title: "The hours",
          narration: "[open]The market's own page lists the days. [hours]Monday to Saturday, mornings only.",
          scenes: [
            {
              at: "open",
              elements: [
                {
                  type: "clip",
                  at: "s",
                  layout: "single",
                  panes: [{ src: "hours-page", camera: [{ at: "hours", rect: "event:hours", pad: 0 }] }],
                },
              ],
            },
          ],
        },
      ]),
    );
    const { parts } = await buildThread({
      threadPath: join(content, "thread.json"),
      outDir: join(tmp, "feed"),
      tts: new FakeTts(),
    });
    const clip = parts[0]!.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(clip.panes[0]!.camera[0]!.rect).toEqual(ev.rect);
    expect(clip.panes[0]!.url).toBe("https://quoted.example/hours");
    expect(clip.credit).toMatch(/^Source: quoted\.example, page as of \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
