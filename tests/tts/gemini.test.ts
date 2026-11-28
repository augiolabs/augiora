import { describe, expect, it } from "vitest";
import { GEMINI_TTS_MODEL, GeminiTts, GeminiTtsError } from "../../src/tts/gemini";
import { makeWav, parseWav } from "../../src/tts/wav";

const KEY = "test-key-not-real";
const VOICE = "Sulafat";
const TEXT = "Hello there.";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

type Call = { url: string; init: RequestInit };
function mockFetch(respond: (body: Record<string, unknown>, i: number) => Response) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(JSON.parse(String(init.body)), calls.length - 1);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const ok = (j: unknown) =>
  new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });

/** A Gemini response whose first step echoes text (no `data`) and whose second carries the WAV audio. */
function response(wav: Uint8Array, usage?: { inputTokens: number; outputTokens: number }): Record<string, unknown> {
  return {
    steps: [
      { content: [{ type: "text", text: "echo", mime_type: "text/plain" }] },
      { content: [{ type: "audio", mime_type: "audio/wav", data: toBase64(wav) }] },
    ],
    usage: { total_input_tokens: usage?.inputTokens ?? 0, total_output_tokens: usage?.outputTokens ?? 0 },
  };
}

describe("GeminiTts", () => {
  it("posts the exact Interactions request shape without a style", async () => {
    const wav = makeWav(new Uint8Array(48000), 24000);
    const { f, calls } = mockFetch(() => ok(response(wav)));
    await new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT);
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(c.init.method).toBe("POST");
    expect((c.init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect((c.init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(String(c.init.body))).toEqual({
      model: "gemini-3.8-flash-tts",
      input: [{ type: "user_input", content: [{ type: "text", text: TEXT }] }],
      response_format: { type: "audio", mime_type: "audio/wav", sample_rate: 24000 },
      generation_config: { speech_config: [{ voice: VOICE }] },
    });
  });

  it("adds the speech_metadata annotation when a style is set", async () => {
    const wav = makeWav(new Uint8Array(480), 24000);
    const { f, calls } = mockFetch(() => ok(response(wav)));
    await new GeminiTts({ apiKey: KEY, voice: VOICE, style: "cheerful", fetch: f }).synthesize(TEXT);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.input[0].content[0]).toEqual({
      type: "text",
      text: TEXT,
      annotations: [{ type: "speech_metadata", style: "cheerful" }],
    });
  });

  it("returns the WAV audio, mime, duration and summed usage", async () => {
    const wav = makeWav(new Uint8Array(48000), 24000); // 1 s at 24 kHz
    const { f } = mockFetch(() => ok(response(wav, { inputTokens: 74, outputTokens: 396 })));
    const r = await new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT);
    expect(r.mime).toBe("audio/wav");
    expect([...r.audio]).toEqual([...wav]);
    expect(r.durationSec).toBeCloseTo(1, 5);
    expect(r.usage).toEqual({ inputTokens: 74, outputTokens: 396 });
  });

  it("chunks long text into several requests, concatenates audio and adds up durations and usage", async () => {
    const text = "Alpha bravo charlie. Delta echo foxtrot. Golf hotel india. Juliet kilo lima.";
    const { f, calls } = mockFetch((body) => {
      const pieceText = (body.input as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!.text;
      const samples = pieceText.length * 100;
      const wav = makeWav(new Uint8Array(samples * 2), 24000);
      return ok(response(wav, { inputTokens: pieceText.length, outputTokens: pieceText.length * 2 }));
    });
    const r = await new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f, maxChars: 15 }).synthesize(text);
    const pieces = calls.map(
      (c) =>
        (JSON.parse(String(c.init.body)).input as Array<{ content: Array<{ text: string }> }>)[0]!.content[0]!
          .text as string,
    );
    expect(calls.length).toBeGreaterThan(1);
    expect(pieces.join(" ")).toBe(text);
    expect(parseWav(r.audio).pcm.length).toBe(pieces.reduce((n, p) => n + p.length * 200, 0));
    expect(r.durationSec).toBeCloseTo(
      pieces.reduce((n, p) => n + (p.length * 100) / 24000, 0),
      5,
    );
    expect(r.usage).toEqual({
      inputTokens: pieces.reduce((n, p) => n + p.length, 0),
      outputTokens: pieces.reduce((n, p) => n + p.length * 2, 0),
    });
  });

  it("reports a non-2xx status with a truncated body and never the key", async () => {
    const { f } = mockFetch(
      () => new Response(`{"error":{"message":"bad key ${KEY} and a long tail"}}`, { status: 401 }),
    );
    const err = await new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT).catch((e) => e);
    expect(err).toBeInstanceOf(GeminiTtsError);
    expect(err.message).toContain("HTTP 401");
    expect(err.message).toContain("bad key");
    expect(err.message).not.toContain(KEY);
  });

  it("throws when the response has no audio", async () => {
    const { f } = mockFetch(() => ok({ steps: [{ content: [{ type: "text", text: "echo" }] }], usage: {} }));
    await expect(new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT)).rejects.toThrow("no audio");
  });

  it("throws when the audio is not a valid WAV", async () => {
    const { f } = mockFetch(() => ok(response(new Uint8Array([1, 2, 3, 4]))));
    await expect(new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT)).rejects.toBeInstanceOf(
      GeminiTtsError,
    );
  });

  it("guards the constructor and empty text", async () => {
    expect(() => new GeminiTts({ apiKey: "", voice: VOICE })).toThrow(GeminiTtsError);
    expect(() => new GeminiTts({ apiKey: KEY, voice: "" })).toThrow(GeminiTtsError);
    const tts = new GeminiTts({
      apiKey: KEY,
      voice: VOICE,
      fetch: mockFetch(() => ok(response(makeWav(new Uint8Array(2), 24000)))).f,
    });
    await expect(tts.synthesize("")).rejects.toBeInstanceOf(GeminiTtsError);
    await expect(tts.synthesize("   ")).rejects.toBeInstanceOf(GeminiTtsError);
  });

  it("wraps a fetch rejection and redacts the key", async () => {
    const f = (async () => {
      throw new Error(`network down, key ${KEY}`);
    }) as unknown as typeof fetch;
    const err = await new GeminiTts({ apiKey: KEY, voice: VOICE, fetch: f }).synthesize(TEXT).catch((e) => e);
    expect(err).toBeInstanceOf(GeminiTtsError);
    expect(err.message).toContain("network down");
    expect(err.message).not.toContain(KEY);
  });

  it("has an identity that changes with model, voice and style and never holds the key", () => {
    const id = (o: Partial<ConstructorParameters<typeof GeminiTts>[0]>) =>
      new GeminiTts({ apiKey: KEY, voice: "v", ...o }).identity;
    expect(id({})).toBe(`gemini:${GEMINI_TTS_MODEL}:v:""`);
    expect(id({})).not.toContain(KEY);
    expect(new Set([id({}), id({ voice: "w" }), id({ model: "other" }), id({ style: "cheerful" })]).size).toBe(4);
  });
});
