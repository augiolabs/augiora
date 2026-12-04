import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildThread } from "../scripts/build-thread";
import { paceTts } from "../scripts/thread-check";
import type { TimedPart } from "../src/scene/types";
import { PHONE, ready } from "./helpers";

const NARRATION = "[a]The river is wide. [b]Then the path turns toward the old stone bridge.";
const CALM_OUT = "public/feed/e2e-pace-calm";
const FAST_OUT = "public/feed/e2e-pace-fast";
const SHOTS = "/opt/cursor/artifacts";

let calm: TimedPart[] = [];
let fast: TimedPart[] = [];

function writeContent(root: string, title: string, charsPerSec: number): string {
  const dir = join(root, title);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "augio.json"),
    JSON.stringify({
      title,
      language: "en",
      voice: {
        id: "Sulafat",
        style: "Warm, calm, clear teacher; knowledgeable, not salesy.",
        model: "gemini-3.8-flash-tts",
        charsPerSec,
      },
    }),
  );
  writeFileSync(
    join(dir, "thread.json"),
    JSON.stringify([
      {
        title,
        narration: NARRATION,
        scenes: [
          {
            at: "a",
            elements: [{ type: "text", at: "s", x: 60, y: 480, text: "The river", size: 90, color: "ink" }],
          },
          {
            at: "b",
            elements: [{ type: "text", at: "s", x: 60, y: 480, text: "The bridge", size: 90, color: "emphasis" }],
          },
        ],
      },
    ]),
  );
  return join(dir, "thread.json");
}

test.beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "agu-e2e-pace-"));
  mkdirSync(SHOTS, { recursive: true });
  rmSync(CALM_OUT, { recursive: true, force: true });
  rmSync(FAST_OUT, { recursive: true, force: true });
  calm = (
    await buildThread({
      threadPath: writeContent(root, "Calm voice", 10),
      outDir: CALM_OUT,
      tts: paceTts(join(root, "Calm voice")),
      urlBase: "/feed/e2e-pace-calm",
    })
  ).parts;
  fast = (
    await buildThread({
      threadPath: writeContent(root, "Fast voice", 20),
      outDir: FAST_OUT,
      tts: paceTts(join(root, "Fast voice")),
      urlBase: "/feed/e2e-pace-fast",
    })
  ).parts;
  rmSync(root, { recursive: true, force: true });
});

test.afterAll(() => {
  rmSync(CALM_OUT, { recursive: true, force: true });
  rmSync(FAST_OUT, { recursive: true, force: true });
});

test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

test("the same instant shows the calm voice still on the river and the fast voice on the bridge", async ({ page }) => {
  expect(calm[0]!.durationSec).toBeCloseTo(fast[0]!.durationSec * 2, 5);
  const scene = (parts: TimedPart[], label: string) =>
    parts[0]!.elements.find((e) => e.type === "text" && e.text === label)!;
  const calmBridge = scene(calm, "The bridge").t0;
  const fastBridge = scene(fast, "The bridge").t0;
  const t = (calmBridge + fastBridge) / 2;
  expect(fastBridge).toBeLessThan(t);
  expect(t).toBeLessThan(calmBridge);

  const show = async (parts: TimedPart[], shot: string) => {
    await page.unroute("**/api/feed");
    await page.route("**/api/feed", (route) => route.fulfill({ json: { version: 1, parts } }));
    await ready(page);
    const texts = await page.evaluate(async (at) => {
      window.__agu.seek(1, at);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return window.__agu.ops(0, at).flatMap((o) => {
        if (typeof o === "object" && o !== null && "text" in o && typeof o.text === "string") return [o.text];
        return [];
      });
    }, t);
    await page.locator('.part[data-n="1"] canvas').screenshot({ path: shot });
    return texts;
  };

  const calmTexts = await show(calm, join(SHOTS, "pace_calm_at_same_instant.png"));
  const fastTexts = await show(fast, join(SHOTS, "pace_fast_at_same_instant.png"));
  expect(calmTexts).toContain("The river");
  expect(calmTexts).not.toContain("The bridge");
  expect(fastTexts).toContain("The bridge");
  expect(calmTexts).toContain("wide.");
  expect(fastTexts).not.toContain("wide.");
});
