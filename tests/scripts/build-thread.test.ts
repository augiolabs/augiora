import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CachedTts, main as build } from "../../scripts/build-thread";
import { main as publish } from "../../scripts/publish";
import { parseNarration } from "../../src/scene/narration";
import { LocalWhisperAligner } from "../../src/tts/align";
import { AlignedTts } from "../../src/tts/aligned";
import { FakeTts } from "../../src/tts/fake";
import { GeminiTts } from "../../src/tts/gemini";

const SLUG = "voiced";
const VOICE = { id: "Kore", style: "Brisk and dry.", model: "gemini-3.8-flash-lite-tts" };
const NARRATION = "[a]A short sentence for the test.";
const ARGS = ["--slug", SLUG, "--voice", "gemini", "--aligner", "local", "--dry"];

/** The output of a CLI main, stdout and stderr together. */
async function output(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((m: string) => void lines.push(m));
  const err = vi.spyOn(console, "error").mockImplementation((m: string) => void lines.push(m));
  try {
    await run();
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
  return lines.join("\n");
}

describe("npm run thread's voice", () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "build-voice-"));
    dir = join(root, "content", SLUG);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "thread.json"),
      JSON.stringify([{ title: "Hello", narration: NARRATION, scenes: [{ at: "a", elements: [] }] }]),
    );
    writeFileSync(join(dir, "augio.json"), JSON.stringify({ title: "Voiced", language: "hu", voice: VOICE }));
    vi.stubEnv("AUGIO_CONTENT_DIR", "");
    vi.stubEnv("LOCAL_WHISPER_URL", "");
    vi.stubEnv("GEMINI_API_KEY", "not-a-real-key");
    // The environment names another voice and language: augio.json must win, as it does in a publish.
    vi.stubEnv("GEMINI_VOICE", "Puck");
    vi.stubEnv("AGU_LANGUAGE", "es");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
    process.exitCode = 0;
  });

  it("is the one augio.json names, so a publish reuses what a build voiced", async () => {
    const spoken = parseNarration(NARRATION).spoken;
    expect(await output(() => build(root, ARGS))).toContain(`would spend ${spoken.length} Gemini characters`);

    // Voice the part into the cache under the identity of augio.json's voice; no network.
    const gemini = new GeminiTts({ apiKey: "k", voice: VOICE.id, model: VOICE.model, style: VOICE.style });
    const identity = new AlignedTts(gemini, new LocalWhisperAligner(process.env.LOCAL_WHISPER_URL!), "hu").identity;
    await new CachedTts(new FakeTts(), join(root, ".cache/tts"), identity).synthesize(spoken);

    expect(await output(() => build(root, ARGS))).toContain("would spend 0 Gemini characters");
    expect(await output(() => publish(root, ARGS))).toContain("would voice 0 characters");
  });

  it("still builds a folder without augio.json, and names a broken one", async () => {
    rmSync(join(dir, "augio.json"));
    expect(await output(() => build(root, ARGS))).toMatch(/would spend \d+ Gemini characters/);

    writeFileSync(join(dir, "augio.json"), "{");
    expect(await output(() => build(root, ARGS))).toMatch(/augio\.json is not valid JSON/);
    expect(process.exitCode).toBe(2);
  });
});
