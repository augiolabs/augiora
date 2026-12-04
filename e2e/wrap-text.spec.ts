import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../scripts/build-thread";
import { estimateTextWidth, wrapWords } from "../src/scene/photo";
import { TEXT_LINE, type TimedElement, type TimedPart } from "../src/scene/types";
import { validatePart } from "../src/scene/validate";
import { FakeTts } from "../src/tts/fake";
import { PHONE, ready } from "./helpers";

/**
 * The player draws these three labels. Validation accepts the first and rejects the other two.
 * Parts 2 and 3 are put in the feed anyway, so the canvas shows the overflow the validator refuses.
 */
const SHOTS = ".superpowers/shots";
const OUT = "public/feed/e2e-wrap";

const LABEL = "Recent macOS, Ubuntu or Windows with WSL";
const WORD = "node_modules";
const STACK = "one two three four five six";

type Draft = Record<string, unknown>;

const narration = {
  title: "A wrapped label",
  narration: "[open] The setup fits on three lines, and the voice keeps going.",
};

const fits: Draft[] = [
  { type: "box", at: "s", x: 80, y: 200, w: 540, h: 460, title: "Fits", color: "muted" },
  { type: "text", at: "s", x: 100, y: 400, text: LABEL, size: 56, color: "ink", maxWidth: 500 },
];
const pastWidth: Draft[] = [
  { type: "box", at: "s", x: 80, y: 280, w: 260, h: 240, title: "Max", color: "muted" },
  { type: "text", at: "s", x: 100, y: 460, text: WORD, size: 64, color: "ink", maxWidth: 240 },
];
// The box ends on the safe-area bottom (y 1560). The wrapped lines continue below it.
const pastHeight: Draft[] = [
  { type: "box", at: "s", x: 60, y: 1240, w: 240, h: 320, title: "Safe", color: "muted" },
  { type: "text", at: "s", x: 80, y: 1400, text: STACK, size: 48, color: "ink", maxWidth: 140 },
];

const authored = (elements: Draft[]) => ({ ...narration, scenes: [{ at: "open", elements }] });

let parts: TimedPart[] = [];

function timed(title: string, elements: Draft[], n: number, audio: TimedPart): TimedPart {
  return {
    n,
    title,
    kind: "main",
    audioUrl: audio.audioUrl,
    durationSec: audio.durationSec,
    captions: audio.captions,
    pauses: [],
    elements: elements.map((e) => ({ ...e, t0: 0, t1: audio.durationSec })) as TimedElement[],
  };
}

test.beforeAll(async () => {
  const accepted = validatePart(authored(fits));
  if (!accepted.ok) throw new Error(accepted.errors.join("\n"));
  const tmp = mkdtempSync(join(tmpdir(), "agu-e2e-wrap-"));
  const threadPath = join(tmp, "thread.json");
  writeFileSync(threadPath, JSON.stringify([authored(fits)]));
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  const built = (await buildThread({ threadPath, outDir: OUT, tts: new FakeTts(), urlBase: "/feed/e2e-wrap" }))
    .parts[0]!;
  parts = [
    { ...built, title: "Wrapped, and it fits" },
    timed("A word past its maxWidth", pastWidth, 2, built),
    timed("Lines below the safe area", pastHeight, 3, built),
  ];
  rmSync(tmp, { recursive: true, force: true });
});

test.afterAll(() => rmSync(OUT, { recursive: true, force: true }));

test.use({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: { version: 1, parts } }));
});

type LabelOp = { text: string; x: number; y: number; font: string };

async function hold(page: Page, n: number): Promise<void> {
  await page.evaluate((n) => window.__agu.seek(n, 1), n);
  // Resizing a part's canvas clears it, and the next animation frame paints. Wait for that paint.
  await expect
    .poll(() =>
      page.evaluate((n) => {
        const c = document.querySelector<HTMLCanvasElement>(`.part[data-n="${n}"] canvas`)!;
        if (c.width !== 1080) return 0;
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 0; i < d.length; i += 16) {
          if (Math.abs(d[i]! - 0x10) + Math.abs(d[i + 1]! - 0x11) + Math.abs(d[i + 2]! - 0x12) > 24) ink++;
        }
        return ink;
      }, n),
    )
    .toBeGreaterThan(50);
}

/** Text ops of `size` px, which excludes box titles and captions. */
async function labelOps(page: Page, index: number, size: number): Promise<LabelOp[]> {
  return page.evaluate(
    ({ index, size }) => {
      const font = `${size}px "STIX Two Text", "Times New Roman", serif`;
      return (
        window as unknown as {
          __agu: {
            ops(i: number, t: number): { type: string; text?: string; x?: number; y?: number; font?: string }[];
          };
        }
      ).__agu
        .ops(index, 1)
        .filter((o) => o.type === "text" && o.font === font)
        .map((o) => ({ text: o.text!, x: o.x!, y: o.y!, font: o.font! }));
    },
    { index, size },
  );
}

async function measured(page: Page, text: string, size: number): Promise<number> {
  return page.evaluate(
    ({ text, size }) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `${size}px "STIX Two Text", "Times New Roman", serif`;
      return ctx.measureText(text).width;
    },
    { text, size },
  );
}

/** A region of the real 1080×1920 canvas, not the CSS-scaled element. */
async function saveCrop(
  page: Page,
  n: number,
  box: { x: number; y: number; w: number; h: number },
  file: string,
): Promise<void> {
  const png = await page.evaluate(
    ({ n, box }) => {
      const c = document.querySelector<HTMLCanvasElement>(`.part[data-n="${n}"] canvas`)!;
      const out = document.createElement("canvas");
      out.width = box.w;
      out.height = box.h;
      out.getContext("2d")!.drawImage(c, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      return out.toDataURL("image/png");
    },
    { n, box },
  );
  writeFileSync(join(SHOTS, file), Buffer.from(png.slice(png.indexOf(",") + 1), "base64"));
}

test("a label validation accepts is drawn wrapped inside maxWidth", async ({ page }) => {
  const v = validatePart(authored(fits));
  expect(v.ok ? [] : v.errors).toEqual([]);
  await ready(page);
  await hold(page, 1);
  const ops = await labelOps(page, 0, 56);
  const expected = wrapWords(LABEL, 500, (s) => estimateTextWidth(s, 56));
  expect(ops.map((o) => o.text)).toEqual(expected);
  expect(expected.length).toBeGreaterThan(1);
  expect(await measured(page, LABEL, 56)).toBeGreaterThan(500);
  for (const line of ops) {
    expect(await measured(page, line.text, 56)).toBeLessThanOrEqual(500);
    expect(line.y).toBeLessThanOrEqual(1560);
  }
  expect(ops[1]!.y - ops[0]!.y).toBeCloseTo(56 * TEXT_LINE);
  await saveCrop(page, 1, { x: 60, y: 160, w: 680, h: 560 }, "wrap-accepted.png");
  await page.screenshot({ path: join(SHOTS, "wrap-accepted-player.png") });
});

test("a word validation rejects is drawn past the maxWidth column", async ({ page }) => {
  const v = validatePart(authored(pastWidth));
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.errors.join("\n")).toContain("longest word");
  await ready(page);
  await hold(page, 2);
  const ops = await labelOps(page, 1, 64);
  expect(ops.map((o) => o.text)).toEqual([WORD]);
  expect(await measured(page, WORD, 64)).toBeGreaterThan(240);
  await saveCrop(page, 2, { x: 40, y: 240, w: 640, h: 360 }, "wrap-rejected-word.png");
  await page.screenshot({ path: join(SHOTS, "wrap-rejected-word-player.png") });
});

test("lines validation rejects for height are drawn below the safe area", async ({ page }) => {
  const v = validatePart(authored(pastHeight));
  expect(v.ok).toBe(false);
  if (!v.ok) expect(v.errors.join("\n")).toContain("below 1560");
  await ready(page);
  await hold(page, 3);
  const ops = await labelOps(page, 2, 48);
  expect(ops.map((o) => o.text).join(" ")).toBe(STACK);
  expect(ops.length).toBeGreaterThan(1);
  expect(ops[0]!.y).toBeLessThanOrEqual(1560);
  expect(ops[ops.length - 1]!.y).toBeGreaterThan(1560);
  await saveCrop(page, 3, { x: 40, y: 1180, w: 420, h: 740 }, "wrap-rejected-height.png");
  await page.screenshot({ path: join(SHOTS, "wrap-rejected-height-player.png") });
});
