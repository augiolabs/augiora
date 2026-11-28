import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildThread, charsToSpend, CachedTts } from "../../scripts/build-thread";
import { encodeClip, ffmpegBin, probe } from "../../scripts/clip";
import { assembleVersion } from "../../scripts/publish";
import { clipPlayback } from "../../src/render/frame";
import { parseNarration } from "../../src/scene/narration";
import type { TimedElement } from "../../src/scene/types";
import { FakeTts } from "../../src/tts/fake";
import type { Aligner, AsrWord, TtsProvider } from "../../src/tts/types";
import { compileVersion } from "../../worker/publish-compile";

const ROOT = join(import.meta.dirname, "..", "..");
const asr: AsrWord[] = [
  { word: "Hello", start: 0.2, end: 0.6 },
  { word: "there.", start: 0.6, end: 1.0 },
];

function scriptedAligner(calls: { n: number }): Aligner {
  return {
    identity: "scripted",
    async transcribeWords() {
      calls.n += 1;
      return asr;
    },
  };
}

const augio = {
  title: "Face",
  language: "en",
  voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
};

function thread(withDrawn: boolean) {
  const parts: unknown[] = [
    {
      title: "To camera",
      narration: "[hi] Hello there.",
      speech: { clip: "face" },
      scenes: [
        {
          at: "hi",
          elements: [{ type: "clip", at: "s", layout: "single", panes: [{ src: "face" }] }],
        },
      ],
    },
  ];
  if (withDrawn) {
    parts.push({
      title: "Drawn",
      narration: "[next] A drawn sentence follows.",
      scenes: [
        {
          at: "next",
          elements: [{ type: "text", at: "s", x: 60, y: 180, text: "Drawn", size: 40, color: "ink" }],
        },
      ],
    });
  }
  return parts;
}

/** A content folder whose clip JSON says it has audio. The mp4 is a dummy; the ffmpeg test encodes a real one. */
function contentDir(withDrawn: boolean): { parent: string; dir: string } {
  const parent = mkdtempSync(join(tmpdir(), "agu-face-"));
  const dir = join(parent, "face");
  const clips = join(dir, "clips");
  mkdirSync(clips, { recursive: true });
  writeFileSync(join(dir, "augio.json"), JSON.stringify(augio));
  writeFileSync(join(dir, "source.md"), "A face.\n");
  writeFileSync(join(dir, "thread.json"), JSON.stringify(thread(withDrawn)));
  writeFileSync(join(clips, "face.mp4"), "not a video");
  writeFileSync(join(clips, "face.jpg"), "jpg");
  writeFileSync(
    join(clips, "face.json"),
    JSON.stringify({
      name: "face",
      kind: "other",
      width: 320,
      height: 240,
      duration: 2,
      fps: 30,
      mp4: "face.mp4",
      poster: "face.jpg",
      audio: true,
    }),
  );
  return { parent, dir };
}

describe("clip audio without ffmpeg", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("does not spend voice characters on a clip-audio part, and refuses to build or publish without an aligner", async () => {
    const { parent, dir } = contentDir(true);
    dirs.push(parent);
    const threadPath = join(dir, "thread.json");
    const cache = new CachedTts(new FakeTts(), join(dir, "cache"), "test");
    const drawn = parseNarration("[next] A drawn sentence follows.").spoken.length;
    expect(charsToSpend(threadPath, cache)).toBe(drawn);

    let calls = 0;
    const tts: TtsProvider = {
      async synthesize(text) {
        calls += 1;
        return new FakeTts().synthesize(text);
      },
    };
    const out = mkdtempSync(join(tmpdir(), "agu-face-out-"));
    dirs.push(out);
    await expect(buildThread({ threadPath, outDir: out, tts })).rejects.toThrow(/needs an aligner/);
    await expect(assembleVersion({ root: ROOT, slug: "face", tts, contentDir: parent })).rejects.toThrow(
      /needs an aligner/,
    );
    expect(calls).toBe(0);
  });
});

describe("build and publish a talking-head part", { timeout: 60_000 }, () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("extracts the clip's audio, aligns it instead of calling TTS for that part, and the Worker accepts the upload", async () => {
    const parent = mkdtempSync(join(tmpdir(), "agu-face-"));
    dirs.push(parent);
    const dir = join(parent, "face");
    const bin = ffmpegBin();
    const raw = join(parent, "raw.mp4");
    execFileSync(bin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=30:duration=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      raw,
    ]);
    const meta = encodeClip(
      { input: raw, outDir: join(dir, "clips"), name: "face", kind: "other", audio: true, webm: false },
      bin,
    );
    expect(meta.audio).toBe(true);
    expect(probe(bin, join(dir, "clips", meta.mp4)).audio).toBe(true);
    writeFileSync(join(dir, "augio.json"), JSON.stringify(augio));
    writeFileSync(join(dir, "source.md"), "A face.\n");
    writeFileSync(join(dir, "thread.json"), JSON.stringify(thread(true)));

    let calls = 0;
    const tts: TtsProvider = {
      async synthesize(text) {
        calls += 1;
        return new FakeTts().synthesize(text);
      },
    };
    const callsAlign = { n: 0 };
    const aligner = scriptedAligner(callsAlign);
    const out = mkdtempSync(join(tmpdir(), "agu-face-out-"));
    dirs.push(out);
    const feed = await buildThread({
      threadPath: join(dir, "thread.json"),
      outDir: out,
      tts,
      aligner,
      language: "en",
    });
    expect(calls).toBe(1);
    expect(callsAlign.n).toBe(1);
    expect(feed.parts.map((p) => p.audioUrl)).toEqual(["/feed/part-1.mp3", "/feed/part-2.wav"]);
    expect(feed.parts[0]!.speechClip).toBe("face");
    expect(feed.parts[1]!.speechClip).toBeUndefined();
    const el = feed.parts[0]!.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(el.t0).toBe(0);
    expect(el.panes[0]!.speech).toBe(true);
    expect(clipPlayback(feed.parts[0]!, 0.5)[0]!.time).toBeCloseTo(0.5);
    expect(readFileSync(join(out, "part-1.mp3")).subarray(0, 4).toString("utf8")).not.toBe("RIFF");

    const { files } = await assembleVersion({
      root: ROOT,
      slug: "face",
      tts,
      contentDir: parent,
      aligner,
      language: "en",
    });
    expect(calls).toBe(2);
    expect(callsAlign.n).toBe(2);
    expect(files.has("audio/part-1.mp3")).toBe(true);
    expect(files.has("audio/part-2.wav")).toBe(true);
    const speech = JSON.parse(new TextDecoder().decode(files.get("speech/part-1.json")!)) as {
      mime: string;
      audio: string;
      words: { start: number }[];
      textSha256: string;
    };
    expect(speech.mime).toBe("audio/mpeg");
    expect(speech.audio).toBe("audio/part-1.mp3");
    expect(speech.words[0]!.start).toBeCloseTo(0.2);
    const spoken = parseNarration("[hi] Hello there.").spoken;
    const { textSha256 } = await import("../../worker/replay-tts");
    expect(speech.textSha256).toBe(await textSha256(spoken));

    const texts = new Map([...files].filter(([p]) => p.endsWith(".json") || p.endsWith(".md")));
    const compiled = await compileVersion({
      handle: "fuszti",
      slug: "face",
      version: 1,
      files: texts,
      paths: new Set(files.keys()),
    });
    expect(compiled.ok, compiled.ok ? "" : compiled.errors.join("\n")).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.feed.parts.map((p) => p.audioUrl)).toEqual([
      "/m/fuszti/face/1/audio/part-1.mp3",
      "/m/fuszti/face/1/audio/part-2.wav",
    ]);
    expect(compiled.feed.parts[0]!.speechClip).toBe("face");
    const published = compiled.feed.parts[0]!.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(published.panes[0]!.speech).toBe(true);
    expect(published.t0).toBe(0);
    expect(clipPlayback(compiled.feed.parts[0]!, 0.5)[0]!.time).toBeCloseTo(0.5);
  });
});
