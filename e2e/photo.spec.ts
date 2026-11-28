import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../scripts/build-thread";
import { ffmpegBin } from "../scripts/clip";
import { CommonsProvider, importPhoto } from "../scripts/photo";
import { FakeTts } from "../src/tts/fake";
import type { TimedPart } from "../src/scene/types";
import { PHONE, ready } from "./helpers";

// A small generated image goes through the real import (Commons API mocked, no network) and the real build.
const OUT = "public/feed/e2e-photo";
let parts: TimedPart[] = [];

test.beforeAll(async () => {
  const tmp = mkdtempSync(join(tmpdir(), "agu-e2e-photo-"));
  const raw = join(tmp, "raw.jpg");
  execFileSync(ffmpegBin(), [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=1200x800",
    "-frames:v",
    "1",
    raw,
  ]);
  const commons = (async (url: string | URL) =>
    String(url).startsWith("https://commons.wikimedia.org/")
      ? Response.json({
          query: {
            pages: [
              {
                title: "File:Test pattern.jpg",
                imageinfo: [
                  {
                    width: 1200,
                    height: 800,
                    mime: "image/jpeg",
                    url: "https://upload.wikimedia.org/x/Test_pattern.jpg",
                    descriptionurl: "https://commons.wikimedia.org/wiki/File:Test_pattern.jpg",
                    extmetadata: {
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                      Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Tester">Test Author</a>' },
                      LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
                      AttributionRequired: { value: "true" },
                      ImageDescription: { value: "A test pattern." },
                    },
                  },
                ],
              },
            ],
          },
        })
      : new Response(readFileSync(raw), { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
  const content = join(tmp, "content");
  await importPhoto({
    ref: "File:Test pattern.jpg",
    dir: join(content, "photos"),
    name: "pattern",
    provider: new CommonsProvider(commons),
    fetchFn: commons,
  });
  writeFileSync(
    join(content, "thread.json"),
    JSON.stringify([
      {
        title: "A photo",
        narration:
          "[open]A test pattern sits inside the frame while the voice keeps going. [zoom]Then the camera drifts closer to one corner of it.",
        scenes: [
          {
            at: "open",
            elements: [
              { type: "photo", at: "s", src: "pattern", camera: [{ at: "zoom", rect: [0, 0, 600, 400], dur: 2 }] },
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
      urlBase: "/feed/e2e-photo",
    })
  ).parts;
  rmSync(tmp, { recursive: true, force: true });
});

test.afterAll(() => rmSync(OUT, { recursive: true, force: true }));

type PhotoState = { key: string; src: string; loaded: boolean }[];
const photoState = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as { __agu: { photos(): PhotoState } }).__agu.photos());

/** Pixels in the photo frame that are clearly coloured (the test pattern), not board or chalk. */
const coloured = (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.part[data-n="1"] canvas')!;
    const d = c.getContext("2d")!.getImageData(60, 60, 960, 640).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4)
      if (Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!) > 80) n++;
    return n;
  });

test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

test("a photo is drawn in its frame with its credit, zooms on its marker and lists its credit with links", async ({
  page,
}) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: { version: 1, parts } }));
  await ready(page);

  await expect.poll(async () => (await photoState(page))[0]?.loaded, { timeout: 10_000 }).toBe(true);
  expect((await photoState(page))[0]!.src).toMatch(/\/feed\/e2e-photo\/photos\/pattern\.webp$/);
  await expect.poll(() => coloured(page)).toBeGreaterThan(100_000);

  // The credit line is drawn under the photo whenever it shows.
  const credit = await page.evaluate(() => {
    const ops = (
      window as unknown as { __agu: { ops(i: number, t: number): { type: string; text?: string; y?: number }[] } }
    ).__agu.ops(0, 1);
    return ops.find((o) => o.type === "text" && o.text?.startsWith("Photo:"));
  });
  expect(credit).toMatchObject({ text: "Photo: Test Author, CC BY-SA 4.0, Wikimedia Commons", y: 60 + 640 + 40 });

  // The camera frames the keyframe's rect once its move has run.
  const zoomAt = (parts[0]!.elements[0] as Extract<TimedPart["elements"][number], { type: "photo" }>).camera[0]!.t0;
  const sw = (t: number) =>
    page.evaluate(
      (t) =>
        (window as unknown as { __agu: { ops(i: number, t: number): { type: string; sw?: number }[] } }).__agu
          .ops(0, t)
          .find((o) => o.type === "image")!.sw!,
      t,
    );
  expect(await sw(zoomAt - 0.1)).toBeCloseTo(1200);
  expect(await sw(zoomAt + 2.1)).toBeLessThan(700);

  // Full credits with links under the part.
  const li = page.locator('.part[data-n="1"] .credits li');
  await expect(li).toHaveText("Photo: Test Author, CC BY-SA 4.0, Wikimedia Commons");
  await expect(li.locator("a").first()).toHaveAttribute("href", "https://creativecommons.org/licenses/by-sa/4.0");
  await expect(li.locator("a").nth(1)).toHaveAttribute(
    "href",
    "https://commons.wikimedia.org/wiki/File:Test_pattern.jpg",
  );
});

test("without WebP the JPEG is drawn instead", async ({ page }) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: { version: 1, parts } }));
  await page.route("**/*.webp", (route) => route.fulfill({ status: 415, body: "" }));
  await ready(page);
  await expect.poll(async () => (await photoState(page))[0]?.loaded, { timeout: 10_000 }).toBe(true);
  expect((await photoState(page))[0]!.src).toMatch(/pattern\.jpg$/);
  await expect.poll(() => coloured(page)).toBeGreaterThan(100_000);
});
