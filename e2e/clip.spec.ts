import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../scripts/build-thread";
import { encodeClip, ffmpegBin } from "../scripts/clip";
import { FakeTts } from "../src/tts/fake";
import type { TimedPart } from "../src/scene/types";
import { PHONE, ready } from "./helpers";

// A tiny synthetic recording (ffmpeg testsrc) goes through the real import and build; nothing big is committed.
const OUT = "public/feed/e2e-clip";
let parts: TimedPart[] = [];

test.beforeAll(async () => {
  const tmp = mkdtempSync(join(tmpdir(), "agu-e2e-clip-"));
  const bin = ffmpegBin();
  const raw = join(tmp, "raw.mp4");
  execFileSync(bin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=640x360:rate=30:duration=8",
    "-pix_fmt",
    "yuv420p",
    raw,
  ]);
  const content = join(tmp, "content");
  encodeClip({ input: raw, outDir: join(content, "clips"), name: "pattern", kind: "browser" }, bin);
  writeFileSync(
    join(content, "thread.json"),
    JSON.stringify([
      {
        title: "A recording",
        narration:
          "[open]A test pattern plays inside the frame while the voice keeps going. [zoom]Then the camera moves closer to one corner of it.",
        scenes: [
          {
            at: "open",
            elements: [
              {
                type: "clip",
                at: "s",
                layout: "single",
                panes: [{ src: "pattern", camera: [{ at: "zoom", rect: [0, 0, 320, 180] }] }],
              },
            ],
          },
        ],
      },
    ]),
  );
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  parts = (
    await buildThread({
      threadPath: join(content, "thread.json"),
      outDir: OUT,
      tts: new FakeTts(),
      urlBase: "/feed/e2e-clip",
    })
  ).parts;
  rmSync(tmp, { recursive: true, force: true });
});

test.afterAll(() => rmSync(OUT, { recursive: true, force: true }));

type ClipState = { key: string; time: number; paused: boolean; ready: number }[];
const clipState = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as { __agu: { clips(): ClipState } }).__agu.clips());

test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

test("a recording plays in the frame on the narration clock, pauses with it and zooms on its marker", async ({
  page,
}) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: { version: 1, parts } }));
  await ready(page);

  // Plays, muted and inline, in step with the narration.
  await expect.poll(async () => (await clipState(page))[0]?.time ?? 0, { timeout: 10_000 }).toBeGreaterThan(1);
  const video = page.locator(".clip-media video");
  await expect(video).toHaveCount(1);
  expect(
    await video.evaluate((v: HTMLVideoElement) => [
      v.muted,
      v.playsInline,
      v.currentSrc.endsWith(".webm") || v.currentSrc.endsWith(".mp4"),
    ]),
  ).toEqual([true, true, true]);
  const [audioT, clip] = await page.evaluate(() => {
    const a = (window as unknown as { __agu: { audioTime(): number; clips(): ClipState } }).__agu;
    return [a.audioTime(), a.clips()[0]!] as const;
  });
  expect(clip.paused).toBe(false);
  expect(Math.abs(clip.time - audioT)).toBeLessThan(0.5);

  // The pane shows the recording's colours, not just the board.
  const coloured = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.part[data-n="1"] canvas')!;
    const d = c.getContext("2d")!.getImageData(60, 700, 960, 500).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4)
      if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!) > 80) n++;
    return n;
  });
  expect(coloured).toBeGreaterThan(50_000);

  // Pausing the narration pauses the recording on the narration's frame.
  await page.locator("#transport").click();
  await expect.poll(async () => (await clipState(page))[0]?.paused).toBe(true);
  await page.waitForTimeout(300);
  const held = await page.evaluate(() => {
    const a = (window as unknown as { __agu: { audioTime(): number; clips(): ClipState } }).__agu;
    return { audio: a.audioTime(), clip: a.clips()[0]!.time };
  });
  expect(Math.abs(held.clip - held.audio)).toBeLessThan(0.1);

  // The camera frames the keyframe's rect after its marker.
  const zoomAt = (parts[0]!.elements[0] as Extract<TimedPart["elements"][number], { type: "clip" }>).panes[0]!
    .camera[0]!.t0;
  const sw = (t: number) =>
    page.evaluate((t) => {
      const ops = (
        window as unknown as { __agu: { ops(i: number, t: number): { type: string; sw?: number }[] } }
      ).__agu.ops(0, t);
      return ops.find((o) => o.type === "video")!.sw!;
    }, t);
  expect(await sw(zoomAt - 0.1)).toBeCloseTo(640);
  expect(await sw(zoomAt + 2)).toBeLessThan(400);
});
