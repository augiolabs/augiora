import { execFileSync, spawnSync } from "node:child_process";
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
 *
 * The play-through file is not the source mp3. When the player routes its <audio> element into Web Audio (the level
 * meter), the tap records that graph's output together with the canvas the player is drawing, on one MediaRecorder.
 */
type RoutedWindow = Window & {
  __pageAudios?: HTMLAudioElement[];
  __routedAudio?: HTMLAudioElement;
  __aguRec?: MediaRecorder;
  __aguRecChunks?: Blob[];
  __aguRecError?: string;
};

/** Install before the player starts: remember its <audio> element, and record the Web Audio output with the canvas. */
async function installPlaybackCapture(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() => {
    const Orig = window.Audio;
    const audios: HTMLAudioElement[] = [];
    const Patched = function Audio(this: HTMLAudioElement) {
      const el = new Orig();
      audios.push(el);
      return el;
    } as unknown as typeof window.Audio;
    Patched.prototype = Orig.prototype;
    window.Audio = Patched;
    (window as RoutedWindow).__pageAudios = audios;

    const origCreate = AudioContext.prototype.createMediaElementSource;
    AudioContext.prototype.createMediaElementSource = function (el) {
      const node = origCreate.call(this, el);
      try {
        const tap = this.createMediaStreamDestination();
        node.connect(tap);
        const canvas = document.querySelector<HTMLCanvasElement>('.part[data-n="1"] canvas');
        const tracks = [...tap.stream.getAudioTracks()];
        if (canvas) tracks.push(...canvas.captureStream(30).getVideoTracks());
        const mime = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"].find((t) =>
          MediaRecorder.isTypeSupported(t),
        );
        const rec = new MediaRecorder(new MediaStream(tracks), mime ? { mimeType: mime } : undefined);
        const chunks: Blob[] = [];
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        rec.start(250);
        const w = window as RoutedWindow;
        w.__aguRec = rec;
        w.__aguRecChunks = chunks;
        w.__routedAudio = el;
      } catch (err) {
        (window as RoutedWindow).__aguRecError = err instanceof Error ? err.message : String(err);
      }
      return node;
    };
  });
}

type Clock = { audio: number; video: number; aPaused: boolean; aMuted: boolean; vMuted: boolean; vPaused: boolean };

/** One animation frame of the speech element and the muted picture, read together. */
async function readClocks(page: import("@playwright/test").Page): Promise<Clock> {
  return page.evaluate(
    () =>
      new Promise<Clock>((resolve) => {
        requestAnimationFrame(() => {
          const w = window as RoutedWindow;
          const a = w.__routedAudio ?? w.__pageAudios?.at(-1);
          const v = document.querySelector<HTMLVideoElement>(".clip-media video");
          if (!a || !v) throw new Error("speech audio or clip video is missing");
          resolve({
            audio: a.currentTime,
            video: v.currentTime,
            aPaused: a.paused,
            aMuted: a.muted,
            vMuted: v.muted,
            vPaused: v.paused,
          });
        });
      }),
  );
}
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
  await installPlaybackCapture(page);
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

  // Replay from the start. The click unlocks Web Audio, which starts the capture of the graph's output.
  await page.evaluate(() => window.__agu.seek(1, 0));
  await page.locator("#transport").click();
  await page.waitForFunction(() => (window as RoutedWindow).__aguRec, undefined, { timeout: 5_000 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const w = window as RoutedWindow;
        const a = w.__routedAudio;
        const v = document.querySelector<HTMLVideoElement>(".clip-media video");
        return (
          !!a && !a.paused && !a.muted && a.currentTime > 0.05 && !!v && v.muted && !v.paused && v.currentTime > 0.05
        );
      }),
    )
    .toBe(true);

  const samples: Clock[] = [];
  for (let i = 0; i < 8; i++) {
    samples.push(await readClocks(page));
    await page.waitForTimeout(60);
  }
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  expect(last.audio - first.audio).toBeGreaterThan(0.25);
  for (const s of samples) {
    expect(s.aPaused, `speech audio paused at ${s.audio.toFixed(3)}s`).toBe(false);
    expect(s.aMuted, "speech audio is muted").toBe(false);
    expect(s.vMuted, "picture is not muted").toBe(true);
    expect(s.vPaused, `picture paused at ${s.video.toFixed(3)}s`).toBe(false);
    expect(
      Math.abs(s.video - s.audio),
      `picture ${s.video.toFixed(3)}s vs speech ${s.audio.toFixed(3)}s`,
    ).toBeLessThanOrEqual(0.08);
  }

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

  const captured = join(SHOTS, "clip-speech-with-audio.webm");
  const bytes = await page.evaluate(async () => {
    const w = window as RoutedWindow;
    const rec = w.__aguRec;
    if (!rec) throw new Error(w.__aguRecError ?? "the page never routed its speech element through Web Audio");
    if (rec.state !== "inactive") {
      const stopped = new Promise<void>((resolve) => rec.addEventListener("stop", () => resolve(), { once: true }));
      rec.requestData();
      rec.stop();
      await stopped;
    }
    const blob = new Blob(w.__aguRecChunks ?? [], { type: rec.mimeType });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buf.length; i += 0x8000) {
      binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  });
  writeFileSync(captured, Buffer.from(bytes, "base64"));
  const probed = spawnSync(ffmpegBin(), ["-hide_banner", "-i", captured, "-af", "volumedetect", "-f", "null", "-"], {
    encoding: "utf8",
  });
  const report = `${probed.stderr ?? ""}\n${probed.stdout ?? ""}`;
  expect(report, report).toMatch(/Audio:/);
  const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(report);
  const max = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(report);
  expect(mean, report).not.toBeNull();
  expect(max, report).not.toBeNull();
  // Digital silence sits near -91 dB. The spoken take is far louder than that.
  expect(Number(mean![1])).toBeGreaterThan(-45);
  expect(Number(max![1])).toBeGreaterThan(-25);
});
