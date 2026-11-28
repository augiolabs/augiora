import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  LocalWhisperAligner,
  RestAligner,
  WHISPER_MODEL,
  WorkersAiAligner,
  alignWords,
  normalizeToken,
  wordsFromWhisper,
} from "../../src/tts/align";
import type { AiBinding } from "../../src/tts/align";
import type { AsrWord } from "../../src/tts/types";
import { TtsTimingError } from "../../src/tts/types";

type Fixture = { language: string; source: string; durationSec: number; text: string; asr: AsrWord[] };
const fixture = (name: string): Fixture => JSON.parse(readFileSync(`tests/tts/fixtures/${name}.json`, "utf8"));
const HU = fixture("align-hu");
const ES = fixture("align-es");

/** Starts never go backwards and words never overlap. */
function monotonic(words: { start: number; end: number }[]) {
  for (let i = 1; i < words.length; i++) expect(words[i]!.start).toBeGreaterThanOrEqual(words[i - 1]!.end);
}

const decode = (b64: string): number[] => Array.from(atob(b64), (c) => c.charCodeAt(0));
const ok = (j: unknown) =>
  new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });

describe("alignWords", () => {
  it("maps the Hungarian fixture: 37 script words, the one mis-heard word on the recognised span", () => {
    const words = alignWords(HU.text, HU.asr);
    expect(words).toHaveLength(37);
    for (const w of words) expect(HU.text.slice(w.charStart, w.charEnd)).toBe(w.word);
    monotonic(words);
    for (const w of words) expect(w.end - w.start).toBeGreaterThanOrEqual(0.02);
    // The script said "RAG-ben,", Whisper heard "rákban,": the script word takes exactly that ASR word's span.
    expect(words[5]!.word).toBe("RAG-ben,");
    expect(words[5]!.start).toBe(HU.asr[5]!.start);
    expect(words[5]!.end).toBe(HU.asr[5]!.end);
    // Every other word keeps the ASR time of the word at the same position.
    for (let i = 0; i < words.length; i++) {
      if (i === 5) continue;
      expect(words[i]!.start).toBe(HU.asr[i]!.start);
      expect(words[i]!.end).toBe(HU.asr[i]!.end);
    }
  });

  it("maps the Spanish fixture: all 48 words keep the ASR times", () => {
    const words = alignWords(ES.text, ES.asr);
    expect(words).toHaveLength(48);
    for (let i = 0; i < words.length; i++) {
      expect(ES.text.slice(words[i]!.charStart, words[i]!.charEnd)).toBe(words[i]!.word);
      expect(words[i]!.start).toBe(ES.asr[i]!.start);
      expect(words[i]!.end).toBe(ES.asr[i]!.end);
    }
    monotonic(words);
  });

  it("gives a word the ASR skipped a slot inside the gap between its neighbours", () => {
    const asr = ES.asr.filter((_, i) => i !== 2); // "torno" was never recognised
    const words = alignWords(ES.text, asr);
    expect(words).toHaveLength(48);
    expect(words[2]!.word).toBe("torno");
    expect(words[2]!.start).toBe(ES.asr[1]!.end); // 0.64, where "el" ends
    expect(words[2]!.end).toBe(ES.asr[3]!.start); // 0.94, where "manual," begins
    for (let i = 0; i < words.length; i++) {
      if (i === 2) continue;
      expect(words[i]!.start).toBe(asr[i < 2 ? i : i - 1]!.start);
      expect(words[i]!.end).toBe(asr[i < 2 ? i : i - 1]!.end);
    }
    monotonic(words);
  });

  it("gives lone dashes a time slot and keeps them out of the match ratio", () => {
    const asr: AsrWord[] = [
      { word: "one", start: 0, end: 0.5 },
      { word: "two", start: 0.5, end: 1 },
      { word: "three", start: 1, end: 1.5 },
    ];
    // All 3 anchorable words match, so the default 0.8 passes; counting the dashes would drag it to 0.6.
    const words = alignWords("one - two — three", asr);
    expect(words.map((w) => w.word)).toEqual(["one", "-", "two", "—", "three"]);
    expect(words[0]).toMatchObject({ start: 0, end: 0.5 });
    expect(words[1]!.start).toBe(0.5);
    expect(words[1]!.end).toBeCloseTo(0.52, 10);
    expect(words[2]!.start).toBeCloseTo(0.52, 10);
    expect(words[2]!.end).toBe(1);
    expect(words[3]!.start).toBe(1);
    expect(words[3]!.end).toBeCloseTo(1.02, 10);
    expect(words[4]!.start).toBeCloseTo(1.02, 10);
    expect(words[4]!.end).toBe(1.5);
    monotonic(words);
  });

  it("throws below minMatch with the percentage, throws on empty ASR, and minMatch 0 lets a poor match through", () => {
    const first10 = ES.asr.slice(0, 10);
    expect(() => alignWords(ES.text, first10)).toThrow(TtsTimingError);
    expect(() => alignWords(ES.text, first10)).toThrow(/only 21% of the script words were recognised/);
    expect(() => alignWords(ES.text, [])).toThrow(TtsTimingError);
    // Punctuation-only ASR words normalize to nothing, so they count as no ASR words at all.
    expect(() => alignWords(ES.text, [{ word: "...", start: 0, end: 1 }])).toThrow(TtsTimingError);

    const words = alignWords(ES.text, first10, { minMatch: 0 });
    expect(words).toHaveLength(48);
    for (let i = 0; i < 10; i++) {
      expect(words[i]!.start).toBe(first10[i]!.start);
      expect(words[i]!.end).toBe(first10[i]!.end);
    }
    monotonic(words);
    // The trailing 38 words share the 0.3 s-per-token window past the last matched word.
    expect(words.at(-1)!.end).toBeCloseTo(first10[9]!.end + 0.3 * 38, 6);

    const none = alignWords("a b", [{ word: "x", start: 0, end: 1 }], { minMatch: 0 });
    expect(none).toHaveLength(2);
    monotonic(none);
  });

  it("repairs zero-length and overlapping ASR times in the last pass", () => {
    const asr: AsrWord[] = [
      { word: "a", start: 0, end: 0 },
      { word: "b", start: 0.1, end: 0.5 },
      { word: "c", start: 0.4, end: 0.6 }, // overlaps "b"
    ];
    const words = alignWords("a b c", asr);
    expect(words[0]).toMatchObject({ word: "a", start: 0 });
    expect(words[0]!.end).toBeCloseTo(0.02, 10);
    expect(words[1]).toMatchObject({ word: "b", start: 0.1, end: 0.5 });
    expect(words[2]).toMatchObject({ word: "c", start: 0.5, end: 0.6 }); // pushed past "b"'s end
    monotonic(words);
    for (const w of words) expect(w.end - w.start).toBeGreaterThanOrEqual(0.02 - 1e-9);
  });

  it("fills a leading unmatched word from 0 up to the first recognised word", () => {
    const asr: AsrWord[] = [
      { word: "one", start: 1, end: 1.5 },
      { word: "two", start: 1.5, end: 2 },
    ];
    const words = alignWords("extra one two", asr, { minMatch: 0.5 });
    expect(words[0]).toMatchObject({ word: "extra", start: 0, end: 1 });
    expect(words[1]).toMatchObject({ word: "one", start: 1, end: 1.5 });
    monotonic(words);
  });
});

describe("normalizeToken", () => {
  it("folds case and punctuation, and NFC-folds decomposed accents", () => {
    expect(normalizeToken("Rákban,")).toBe("rákban");
    expect(normalizeToken("RAG-ben,")).toBe("ragben"); // why the Hungarian fixture has one miss
    expect(normalizeToken("Norton,")).toBe("norton");
    const composed = "ő";
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    expect(normalizeToken(decomposed)).toBe(normalizeToken(composed));
    expect(normalizeToken("Ő".normalize("NFD"))).toBe("ő");
    expect(normalizeToken("-")).toBe("");
    expect(normalizeToken("—")).toBe("");
  });
});

describe("wordsFromWhisper", () => {
  it("reads segments[].words[] and trims the words", () => {
    const out = wordsFromWhisper({
      text: "x",
      segments: [
        {
          words: [
            { word: "  A ", start: 0, end: 0.36 },
            { word: "chunking", start: 0.36, end: 0.86 },
          ],
        },
      ],
    });
    expect(out).toEqual([
      { word: "A", start: 0, end: 0.36 },
      { word: "chunking", start: 0.36, end: 0.86 },
    ]);
  });

  it("skips malformed segments and entries", () => {
    const out = wordsFromWhisper({
      segments: [
        "not a segment",
        { words: "not an array" },
        { noWords: true },
        {
          words: [
            { word: 5, start: 0, end: 1 },
            { word: "ok", start: Number.NaN, end: 1 },
            { word: "ok", start: 0, end: Number.POSITIVE_INFINITY },
            null,
            { word: " jó ", start: 1, end: 2 },
          ],
        },
      ],
    });
    expect(out).toEqual([{ word: "jó", start: 1, end: 2 }]);
  });

  it("throws TtsTimingError when no word timings are left", () => {
    const noTimings = "Whisper returned no word timings";
    expect(() => wordsFromWhisper({ segments: [{ words: [] }] })).toThrow(TtsTimingError);
    expect(() => wordsFromWhisper({ segments: [] })).toThrow(noTimings);
    expect(() => wordsFromWhisper({})).toThrow(noTimings);
    expect(() => wordsFromWhisper(null)).toThrow(noTimings);
  });
});

describe("WorkersAiAligner", () => {
  it("sends exactly audio/task/language to the whisper model and returns its word timings", async () => {
    const calls: { model: string; input: Record<string, unknown> }[] = [];
    const ai: AiBinding = {
      async run(model, input) {
        calls.push({ model, input });
        return {
          segments: [
            {
              words: [
                { word: " egy ", start: 0.1, end: 0.4 },
                { word: "szó", start: 0.4, end: 0.9 },
              ],
            },
          ],
        };
      },
    };
    const aligner = new WorkersAiAligner(ai);
    expect(aligner.identity).toBe("whisper-large-v3-turbo@workers-ai");
    expect(WHISPER_MODEL).toBe("@cf/openai/whisper-large-v3-turbo");
    const audio = new Uint8Array([0, 1, 2, 3, 250, 255]);
    const words = await aligner.transcribeWords(audio, "audio/webm", "hu");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(WHISPER_MODEL);
    const b64 = calls[0]!.input.audio;
    expect(typeof b64).toBe("string");
    expect(decode(b64 as string)).toEqual([0, 1, 2, 3, 250, 255]);
    // The probe parameters and nothing else: no vad_filter, no initial_prompt.
    expect(calls[0]!.input).toEqual({ audio: b64, task: "transcribe", language: "hu" });
    expect(words).toEqual([
      { word: "egy", start: 0.1, end: 0.4 },
      { word: "szó", start: 0.4, end: 0.9 },
    ]);
  });
});

describe("RestAligner", () => {
  const TOKEN = "cf-token-not-real";
  const RESULT = { segments: [{ words: [{ word: "hola", start: 0, end: 0.5 }] }] };

  function restFetch(respond: () => Response) {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }) as unknown as typeof fetch;
    return { f, calls };
  }

  it("POSTs the JSON envelope with the bearer token and unwraps result", async () => {
    const { f, calls } = restFetch(() => ok({ success: true, result: RESULT, errors: [] }));
    const aligner = new RestAligner({ accountId: "acc123", token: TOKEN, fetch: f });
    expect(aligner.identity).toBe("whisper-large-v3-turbo@workers-ai");
    const words = await aligner.transcribeWords(new Uint8Array([1, 2, 3]), "audio/mp4", "es");
    expect(calls[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/acc123/ai/run/${WHISPER_MODEL}`);
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>)["Authorization"]).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(decode(body.audio as string)).toEqual([1, 2, 3]);
    expect(body).toEqual({ audio: body.audio, task: "transcribe", language: "es" });
    expect(words).toEqual([{ word: "hola", start: 0, end: 0.5 }]);
  });

  it("reports HTTP failures with a body snippet and never the token", async () => {
    const { f } = restFetch(
      () => new Response(`{"success":false,"errors":[{"message":"bad token ${TOKEN}"}]}`, { status: 403 }),
    );
    const err = await new RestAligner({ accountId: "a", token: TOKEN, fetch: f })
      .transcribeWords(new Uint8Array(), "audio/mp4", "es")
      .catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("Workers AI request failed: HTTP 403");
    expect(err.message).toContain("bad token [token]");
    expect(err.message).not.toContain(TOKEN);
  });

  it("throws when the envelope says success false", async () => {
    const { f } = restFetch(() => ok({ success: false, result: null, errors: [{ code: 7133 }] }));
    await expect(
      new RestAligner({ accountId: "a", token: TOKEN, fetch: f }).transcribeWords(new Uint8Array(), "audio/mp4", "es"),
    ).rejects.toThrow("Workers AI request failed: HTTP 200");
  });
});

describe("LocalWhisperAligner", () => {
  it("POSTs the raw audio with its mime and the language on the URL", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return ok({ words: [{ word: "szia", start: 0, end: 0.6 }] });
    }) as unknown as typeof fetch;
    const aligner = new LocalWhisperAligner("http://127.0.0.1:8792/transcribe", f);
    expect(aligner.identity).toBe("local-whisper");
    const audio = new Uint8Array([9, 8, 7]);
    const words = await aligner.transcribeWords(audio, "audio/wav", "hu");
    expect(calls[0]!.url).toBe("http://127.0.0.1:8792/transcribe?language=hu");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.body).toBe(audio);
    expect((calls[0]!.init.headers as Record<string, string>)["content-type"]).toBe("audio/wav");
    expect(words).toEqual([{ word: "szia", start: 0, end: 0.6 }]);
  });

  it("throws the status when the local server answers non-ok", async () => {
    const f = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    await expect(
      new LocalWhisperAligner("http://127.0.0.1:1/transcribe", f).transcribeWords(new Uint8Array(2), "audio/wav", "hu"),
    ).rejects.toThrow("local whisper answered 500");
  });
});
