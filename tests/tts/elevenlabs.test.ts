import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ElevenLabsError,
  ElevenLabsTts,
  NARRATOR,
  decodeBase64,
  mp3Duration,
  splitText,
  wordsFromAlignment,
} from "../../src/tts/elevenlabs";
import { TtsTimingError } from "../../src/tts/types";
import { compilePart } from "../../src/scene/compile";

/** Shaped like a recorded with-timestamps response: 70 silent MPEG-1 layer III frames, per-character alignment. */
const FIXTURE = JSON.parse(readFileSync("tests/tts/fixtures/elevenlabs-with-timestamps.json", "utf8"));
const TEXT = "Hello there. The loop asks, thinks, and answers!";
const KEY = "test-key-not-real";

type Call = { url: string; init: RequestInit };
function mockFetch(respond: (body: { text: string; model_id: string }, i: number) => Response) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(JSON.parse(String(init.body)), calls.length - 1);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const ok = (j: unknown) =>
  new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });

/** A response for any text: 0.05 s per character, with enough silent MPEG frames to cover it. */
function synthetic(text: string) {
  const cs = [...text];
  const frames = Math.ceil((cs.length * 0.05) / (1152 / 44100));
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0x64]);
  const audio = new Uint8Array(frame.length * frames);
  for (let i = 0; i < frames; i++) audio.set(frame, i * frame.length);
  let bin = "";
  for (const b of audio) bin += String.fromCharCode(b);
  return {
    audio_base64: btoa(bin),
    alignment: {
      characters: cs,
      character_start_times_seconds: cs.map((_, i) => i * 0.05),
      character_end_times_seconds: cs.map((_, i) => (i + 1) * 0.05),
    },
  };
}

describe("ElevenLabsTts", () => {
  it("posts to the with-timestamps endpoint with the key header and the model", async () => {
    const { f, calls } = mockFetch(() => ok(FIXTURE));
    await new ElevenLabsTts({ apiKey: KEY, voiceId: "voice123", fetch: f }).synthesize(TEXT);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/voice123/with-timestamps?output_format=mp3_44100_128",
    );
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>)["xi-api-key"]).toBe(KEY);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      text: TEXT,
      model_id: "eleven_v4",
      voice_settings: { stability: 0.65, similarity_boost: 0.75 },
    });
  });

  it("defaults to the shared narrator config and sends overridden voice settings", async () => {
    expect(NARRATOR).toEqual({ modelId: "eleven_v4", voiceSettings: { stability: 0.65, similarity_boost: 0.75 } });
    const { f, calls } = mockFetch(() => ok(FIXTURE));
    const tts = new ElevenLabsTts({
      apiKey: KEY,
      voiceId: "v",
      modelId: "eleven_v3",
      voiceSettings: { stability: 0.5 },
      fetch: f,
    });
    await tts.synthesize(TEXT);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
      model_id: "eleven_v3",
      voice_settings: { stability: 0.5 },
    });
  });

  it("has an identity that changes with voice, model and settings and never holds the key", () => {
    const id = (o: Partial<ConstructorParameters<typeof ElevenLabsTts>[0]>) =>
      new ElevenLabsTts({ apiKey: KEY, voiceId: "v", ...o }).identity;
    const base = id({});
    expect(base).toContain("eleven_v4");
    expect(base).not.toContain(KEY);
    expect(
      new Set([
        base,
        id({ voiceId: "w" }),
        id({ modelId: "eleven_v3" }),
        id({ voiceSettings: { stability: 0.5, similarity_boost: 0.75 } }),
      ]).size,
    ).toBe(4);
  });

  it("sends up to the eleven_v4 limit of 10,000 characters in one request", async () => {
    const sentence = "This is one short sentence. ";
    const text = sentence.repeat(Math.ceil(10_500 / sentence.length)).trim();
    const { f, calls } = mockFetch((b) => ok(synthetic(b.text)));
    await new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f }).synthesize(text);
    const sent = calls.map((c) => JSON.parse(String(c.init.body)).text as string);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.length).toBeLessThanOrEqual(10_000);
    expect(sent[0]!.length).toBeGreaterThan(9_900);
  });

  it("drops audio tag timings from captions and markers when the API times tag characters", async () => {
    const { f, calls } = mockFetch((b) => ok(synthetic(b.text)));
    const tts = new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f });
    const { timed } = await compilePart(
      {
        title: "T",
        narration: "<warmly> Hello there. [b]<lightly amused> The loop answers.",
        scenes: [{ at: "b", elements: [] }],
      },
      tts,
      1,
      "/feed/part-1.mp3",
    );
    const sent = JSON.parse(String(calls[0]!.init.body)).text as string;
    expect(sent).toBe("[warmly] Hello there. [lightly amused] The loop answers.");
    expect(timed.captions.map((c) => c.text)).toEqual(["Hello", "there.", "The", "loop", "answers."]);
    expect(timed.captions[0]!.t0).toBeCloseTo(sent.indexOf("Hello") * 0.05, 5);
    const the = timed.captions[2]!;
    expect(the.t0).toBeCloseTo(sent.indexOf("The") * 0.05, 5);
    expect(timed.elements).toEqual([]);
  });

  it("returns mp3 audio, word timings indexed into the text, and the decoded duration", async () => {
    const { f } = mockFetch(() => ok(FIXTURE));
    const r = await new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f }).synthesize(TEXT);
    expect(r.mime).toBe("audio/mpeg");
    expect(r.audio.length).toBe(70 * 417);
    expect(r.durationSec).toBeCloseTo((70 * 1152) / 44100, 5);
    expect(r.words.map((w) => w.word)).toEqual([
      "Hello",
      "there.",
      "The",
      "loop",
      "asks,",
      "thinks,",
      "and",
      "answers!",
    ]);
    for (const w of r.words) expect(TEXT.slice(w.charStart, w.charEnd)).toBe(w.word);
    expect(r.words[0]).toMatchObject({ start: 0, end: 0.175, charStart: 0, charEnd: 5 });
    expect(r.words[1]!.start).toBeCloseTo(0.195, 5);
    expect(r.words.at(-1)!.end).toBeCloseTo(1.575, 5);
  });

  it("feeds compilePart so markers and captions land on real word times", async () => {
    const { f } = mockFetch(() => ok(FIXTURE));
    const tts = new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f });
    const { timed } = await compilePart(
      {
        title: "T",
        narration: "Hello there. [b]The loop asks, thinks, and answers!",
        scenes: [{ at: "b", elements: [] }],
      },
      tts,
      1,
      "/feed/part-1.mp3",
    );
    expect(timed.captions.length).toBeGreaterThan(0);
    expect(timed.durationSec).toBeCloseTo(1.8286, 3);
  });

  it("reports a non-2xx status with a body snippet and never the key", async () => {
    const { f } = mockFetch(
      () => new Response(`{"detail":{"status":"invalid_api_key","message":"bad key ${KEY}"}}`, { status: 401 }),
    );
    const err = await new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f }).synthesize(TEXT).catch((e) => e);
    expect(err).toBeInstanceOf(ElevenLabsError);
    expect(err.message).toContain("HTTP 401");
    expect(err.message).toContain("invalid_api_key");
    expect(err.message).not.toContain(KEY);
  });

  it("throws TtsTimingError when alignment is missing or does not match the text", async () => {
    const missing = mockFetch(() => ok({ audio_base64: FIXTURE.audio_base64, alignment: null }));
    await expect(
      new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: missing.f }).synthesize(TEXT),
    ).rejects.toBeInstanceOf(TtsTimingError);
    const shifted = mockFetch(() => ok({ ...FIXTURE, alignment: FIXTURE.normalized_alignment }));
    await expect(
      new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: shifted.f }).synthesize(TEXT),
    ).rejects.toBeInstanceOf(TtsTimingError);
    const short = mockFetch(() =>
      ok({ ...FIXTURE, alignment: { ...FIXTURE.alignment, character_end_times_seconds: [0.1] } }),
    );
    await expect(
      new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: short.f }).synthesize(TEXT),
    ).rejects.toBeInstanceOf(TtsTimingError);
  });

  it("splits text over the limit on sentence ends and stitches audio and times", async () => {
    const text = "One two three. Four five six. Seven eight nine.";
    const { f, calls } = mockFetch((b) => ok(synthetic(b.text)));
    const r = await new ElevenLabsTts({ apiKey: KEY, voiceId: "v", fetch: f, maxChars: 30 }).synthesize(text);
    expect(calls.map((c) => JSON.parse(String(c.init.body)).text)).toEqual([
      "One two three. Four five six.",
      "Seven eight nine.",
    ]);
    for (const w of r.words) expect(text.slice(w.charStart, w.charEnd)).toBe(w.word);
    const seven = r.words.find((w) => w.word === "Seven")!;
    const firstDur = mp3Duration(decodeBase64(synthetic("One two three. Four five six.").audio_base64))!;
    expect(seven.start).toBeCloseTo(firstDur, 5);
    expect(r.durationSec).toBeGreaterThan(seven.end);
    expect(r.words.map((w) => w.start)).toEqual([...r.words.map((w) => w.start)].sort((a, b) => a - b));
  });
});

describe("helpers", () => {
  it("splitText keeps every piece within the limit and falls back to whitespace", () => {
    const text = "a".repeat(5) + " " + "b".repeat(5) + " " + "c".repeat(5);
    const pieces = splitText(text, 11);
    expect(pieces.every((p) => p.text.length <= 11)).toBe(true);
    for (const p of pieces) expect(text.slice(p.start, p.start + p.text.length)).toBe(p.text);
    expect(pieces.map((p) => p.text).join(" ")).toBe(text);
    expect(splitText("short", 10)).toEqual([{ text: "short", start: 0 }]);
  });

  it("wordsFromAlignment groups characters by whitespace", () => {
    const text = "Hi  you";
    const cs = [...text];
    const words = wordsFromAlignment(text, {
      characters: cs,
      character_start_times_seconds: cs.map((_, i) => i),
      character_end_times_seconds: cs.map((_, i) => i + 1),
    });
    expect(words).toEqual([
      { word: "Hi", start: 0, end: 2, charStart: 0, charEnd: 2 },
      { word: "you", start: 4, end: 7, charStart: 4, charEnd: 7 },
    ]);
  });

  it("decodeBase64 works without Buffer", () => {
    expect([...decodeBase64("AAEC/w==")]).toEqual([0, 1, 2, 255]);
  });
});
