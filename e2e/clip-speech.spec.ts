import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildThread } from "../scripts/build-thread";
import { encodeClip, ffmpegBin } from "../scripts/clip";
import type { TimedPart } from "../src/scene/types";
import type { Aligner, AsrWord, TtsProvider } from "../src/tts/types";
import { PHONE, ready } from "./helpers";

/**
 * Spoken words from e2e/fixtures/talking-head (espeak-ng, one clip per word, gaps measured). The build aligns that
 * recording instead of calling a voice. The player then plays the extracted track, muted picture, captions on the
 * spoken word, and a marker that reveals "Marked" when "there" is said.
 */
const FIXTURE = join(import.meta.dirname, "fixtures", "talking-head");
const speech = JSON.parse(readFileSync(join(FIXTURE, "speech.json"), "utf8")) as {
  narration: string;
  words: AsrWord[];
};
const OUT = "public/feed/e2e-face";
const SHOTS = ".superpowers/shots";

const aligner: Aligner = {
  identity: "measured-words",
  async transcribeWords() {
    return speech.words;
  },
};

const tts: TtsProvider = {
  async synthesize() {
    throw new Error("TTS was called for a clip-audio part");
  },
};

let part: TimedPart;

test.describe.configure({ timeout: 180_000 });
test.use({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true, video: "on" });

test.beforeAll(async () => {
  const tmp = mkdtempSync(join(tmpdir(), "agu-e2e-face-"));
  const bin = ffmpegBin();
  const raw = join(tmp, "raw.mp4");
  // The picture is a moving test pattern long enough to hold the spoken take. The wav is the take's voice.
  execFileSync(bin, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=480x640:rate=30:duration=8",
    "-i",
    join(FIXTURE, "speech.wav"),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    raw,
  ]);
  const content = join(tmp, "content");
  encodeClip({ input: raw, outDir: join(content, "clips"), name: "face", kind: "other", audio: true }, bin);
  writeFileSync(
    join(content, "thread.json"),
    JSON.stringify([
      {
        title: "To camera",
        narration: speech.narration,
        speech: { clip: "face" },
        scenes: [
          {
            at: "hi",
            elements: [
              {
                type: "clip",
                at: "s",
                layout: "single",
                panes: [{ src: "face", camera: [{ at: "watch", rect: [0, 0, 200, 260] }] }],
              },
              { type: "text", at: "there", x: 80, y: 280, text: "Marked", size: 72, color: "emphasis" },
            ],
          },
        ],
      },
    ]),
  );
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  part = (
    await buildThread({
      threadPath: join(content, "thread.json"),
      outDir: OUT,
      tts,
      aligner,
      language: "en",
      urlBase: "/feed/e2e-face",
    })
  ).parts[0]!;
  rmSync(tmp, { recursive: true, force: true });
});

test.afterAll(() => rmSync(OUT, { recursive: true, force: true }));

type Op = { type: string; text?: string; color?: string; font?: string; sw?: number };

test("plays the clip's own voice, keeps the picture in lip sync, and lands captions and a marker on the spoken words", async ({
  page,
}) => {
  const feed = JSON.parse(readFileSync(join(OUT, "feed.json"), "utf8")) as { parts: TimedPart[] };
  await page.route("**/api/feed", (route) => route.fulfill({ json: feed }));
  await ready(page);

  expect(part.speechClip).toBe("face");
  expect(part.audioUrl).toMatch(/\/part-1\.mp3$/);
  const hello = part.captions.find((c) => c.text === "Hello")!;
  const there = part.captions.find((c) => c.text === "there.")!;
  const watch = part.captions.find((c) => c.text === "Watch")!;
  expect(hello.t0).toBeCloseTo(0, 1);
  expect(there.t0).toBeGreaterThan(hello.t1 - 0.05);
  expect(watch.t0).toBeGreaterThan(there.t1 - 0.05);

  const video = page.locator(".clip-media video");
  await expect(video).toHaveCount(1);
  expect(await video.evaluate((v: HTMLVideoElement) => [v.muted, v.defaultMuted, v.playsInline])).toEqual([
    true,
    true,
    true,
  ]);
  const loaded = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((e) => e.name)
      .filter((n) => n.includes("e2e-face")),
  );
  expect(loaded.some((n) => n.endsWith(".mp3"))).toBe(true);

  // Replay from the start so the recording shows the voice, the captions and the marker in order.
  await page.evaluate(() => window.__agu.seek(1, 0));
  await page.locator("#transport").click();

  const during = async (word: string, shot: string) => {
    let taken = false;
    await expect
      .poll(
        async () => {
          const hit = await page.evaluate((word) => {
            const t = window.__agu.audioTime();
            const ops = window.__agu.ops(0, t) as Op[];
            const cap = ops.find((o) => o.type === "text" && o.text === word && o.font?.includes("italic"));
            const clip = window.__agu.clips()[0];
            return {
              yellow: cap?.color === "#E8CB6A",
              marked: ops.some((o) => o.type === "text" && o.text === "Marked"),
              sw: ops.find((o) => o.type === "video")?.sw ?? null,
              audio: t,
              clip: clip?.time ?? null,
              paused: clip?.paused ?? true,
            };
          }, word);
          if (hit.yellow && !taken) {
            taken = true;
            await page.screenshot({ path: join(SHOTS, shot) });
          }
          return hit;
        },
        { timeout: 8_000, intervals: [40] },
      )
      .toMatchObject({ yellow: true, paused: false });
    return page.evaluate((word) => {
      const t = window.__agu.audioTime();
      const ops = window.__agu.ops(0, t) as Op[];
      const cap = ops.find((o) => o.type === "text" && o.text === word && o.font?.includes("italic"));
      const clip = window.__agu.clips()[0]!;
      return {
        yellow: cap?.color === "#E8CB6A",
        marked: ops.some((o) => o.type === "text" && o.text === "Marked"),
        sw: ops.find((o) => o.type === "video")?.sw ?? null,
        drift: Math.abs(clip.time - t),
      };
    }, word);
  };

  const atHello = await during("Hello", "clip-speech-hello.png");
  expect(atHello.marked).toBe(false);
  expect(atHello.drift).toBeLessThan(0.15);

  const atThere = await during("there.", "clip-speech-there.png");
  expect(atThere.marked).toBe(true);
  expect(atThere.drift).toBeLessThan(0.15);

  const atWatch = await during("Watch", "clip-speech-watch.png");
  expect(atWatch.marked).toBe(true);
  expect(atWatch.drift).toBeLessThan(0.15);
  // The camera key is on this word; the move takes 0.9s, and the framed picture stays after it.
  await page.waitForFunction((t0) => window.__agu.audioTime() >= t0 + 0.95, watch.t0);
  await page.screenshot({ path: join(SHOTS, "clip-speech-watch.png") });
  const zoomed = await page.evaluate(() => {
    const ops = window.__agu.ops(0, window.__agu.audioTime()) as Op[];
    return ops.find((o) => o.type === "video")?.sw ?? null;
  });
  expect(zoomed).not.toBeNull();
  expect(atHello.sw).not.toBeNull();
  expect(zoomed!).toBeLessThan(atHello.sw!);

  await page.locator("#transport").click();
  await expect.poll(() => page.evaluate(() => window.__agu.clips()[0]?.paused)).toBe(true);
  const held = await page.evaluate(() => {
    const clip = window.__agu.clips()[0]!;
    return Math.abs(clip.time - window.__agu.audioTime());
  });
  expect(held).toBeLessThan(0.08);
});
