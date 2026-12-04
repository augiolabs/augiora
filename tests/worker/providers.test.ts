import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StepRunner } from "../../src/agent/types";
import { FakeSearch } from "../../src/agent/fakes";
import { TavilySearch } from "../../src/agent/tavily";
import { AlignedTts } from "../../src/tts/aligned";
import { GeminiTts } from "../../src/tts/gemini";
import { makeWav } from "../../src/tts/wav";
import type { Aligner } from "../../src/tts/types";
import { FakeTts } from "../../src/tts/fake";
import { EmptySearch, ScriptedModel, fakeProviders, providersFor } from "../../worker/fakes";
import { processQuestion } from "../../worker/pipeline";
import { makeEnv } from "./helpers";

/** A real voice needs Gemini and a Whisper to time it: here the AI binding, which providersFor only holds, never calls. */
const VOICE = { GEMINI_API_KEY: "test-key-not-real", AI: { run: async () => ({}) } as unknown as Ai };

describe("providersFor", () => {
  it("uses fakes under USE_FAKES even when a voice is configured", () => {
    expect(providersFor(makeEnv(VOICE).env)!.tts).toBeInstanceOf(FakeTts);
  });

  it("times that fake voice at the augio's pace", async () => {
    const slow = providersFor(makeEnv({ USE_FAKES: "true" }).env, {
      language: "en",
      voice: "Sulafat",
      charsPerSec: 10,
    })!;
    const plain = providersFor(makeEnv({ USE_FAKES: "true" }).env)!;
    expect((await slow.tts.synthesize("hello")).durationSec).toBeCloseTo(0.5, 5);
    expect((await plain.tts.synthesize("hello")).durationSec).toBeCloseTo(5 / 15.5, 5);
  });

  it("uses Gemini timed by Whisper for the voice when USE_FAKES is off and the model is real too", () => {
    expect(providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE }).env)!.tts).toBeInstanceOf(
      AlignedTts,
    );
  });

  it("uses OpenRouter for the model with the default id and a spend cap when model and voice are both real", () => {
    const p = providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "test-key-not-real", ...VOICE }).env)!;
    expect(p.model).not.toBeInstanceOf(ScriptedModel);
    expect(p.kinds.model).toBe("openrouter:deepseek/deepseek-v4.1-flash");
    expect(p.maxCostUsd).toBe(0.05);
    expect(p.tts).toBeInstanceOf(AlignedTts);
  });

  it("reads AGU_MODEL and AGU_MAX_RUN_USD", () => {
    const p = providersFor(
      makeEnv({
        USE_FAKES: "false",
        OPENROUTER_API_KEY: "k",
        ...VOICE,
        AGU_MODEL: "z-ai/glm-5.3-flash",
        AGU_MAX_RUN_USD: "0.02",
      }).env,
    )!;
    expect(p.kinds.model).toBe("openrouter:z-ai/glm-5.3-flash");
    expect(p.maxCostUsd).toBe(0.02);
  });

  it("keeps the scripted model and no cap under USE_FAKES, even with a key and an invalid cap", () => {
    const p = providersFor(makeEnv({ OPENROUTER_API_KEY: "k", AGU_MAX_RUN_USD: "abc" }).env)!;
    expect(p.model).toBeInstanceOf(ScriptedModel);
    expect(p.maxCostUsd).toBeUndefined();
  });

  it("uses Tavily for search when its key is present", () => {
    const p = providersFor(
      makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE, TAVILY_API_KEY: "tvly-test" }).env,
    )!;
    expect(p.search).toBeInstanceOf(TavilySearch);
    expect(p.kinds.search).toBe("tavily");
    expect(providersFor(makeEnv({ TAVILY_API_KEY: "tvly-test" }).env)!.search).toBeInstanceOf(FakeSearch);
  });

  it("never puts a key into kinds", () => {
    const p = providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "sk-secret", ...VOICE }).env)!;
    expect(JSON.stringify(p.kinds)).not.toMatch(/sk-secret|test-key-not-real/);
  });

  it("is null when USE_FAKES is off and the voice is not fully configured", () => {
    expect(providersFor(makeEnv({ USE_FAKES: "false" }).env)).toBeNull();
    expect(providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", GEMINI_API_KEY: "k" }).env)).toBeNull(); // no Whisper for word times
    expect(providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", AI: VOICE.AI }).env)).toBeNull(); // no Gemini key
  });

  it("reads the voice, model, style and language, and names them in kinds without any key", () => {
    const over = { USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE };
    expect(providersFor(makeEnv(over).env)!.kinds.tts).toBe("gemini:gemini-3.8-flash-tts:Sulafat+workers-ai:en");
    const p = providersFor(
      makeEnv({
        ...over,
        GEMINI_VOICE: "voice_abc",
        GEMINI_TTS_MODEL: "gemini-3.8-flash-lite-tts",
        AGU_LANGUAGE: "hu",
        AGU_VOICE_STYLE: "",
      }).env,
    )!;
    expect(p.kinds.tts).toBe("gemini:gemini-3.8-flash-lite-tts:voice_abc+workers-ai:hu");
    expect(JSON.stringify(p.kinds)).not.toContain("test-key-not-real");
    expect((p.tts as AlignedTts).identity).toContain(JSON.stringify("")); // an empty style is kept, not replaced by the default
  });

  it("is null for a language that is not a BCP-47 primary tag", () => {
    for (const bad of ["EN", "english", "h", "hu-HU"])
      expect(
        providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE, AGU_LANGUAGE: bad }).env),
      ).toBeNull();
  });

  it("times the voice with the local whisper when LOCAL_STT_URL is set, over the AI binding", () => {
    const p = providersFor(
      makeEnv({
        USE_FAKES: "false",
        OPENROUTER_API_KEY: "k",
        ...VOICE,
        LOCAL_STT_URL: "http://127.0.0.1:8792/transcribe",
      }).env,
    )!;
    expect(p.kinds.tts).toBe("gemini:gemini-3.8-flash-tts:Sulafat+local-whisper:en");
  });

  it("is null outside USE_FAKES when only the model is real: no scripted parts served to the public", () => {
    expect(providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "test-key-not-real" }).env)).toBeNull();
  });

  it("is null outside USE_FAKES when only the voice is real", () => {
    expect(providersFor(makeEnv({ USE_FAKES: "false", ...VOICE }).env)).toBeNull();
  });

  it("searches nothing outside USE_FAKES without a Tavily key, never FakeSearch's scripted links", async () => {
    const p = providersFor(makeEnv({ USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE }).env)!;
    expect(p.search).toBeInstanceOf(EmptySearch);
    expect(p.search).not.toBeInstanceOf(FakeSearch);
    expect(await p.search.search("anything")).toEqual([]);
    expect(p.kinds.search).toBe("none");
  });

  it("is null when AGU_MAX_RUN_USD is set but invalid, so a misconfigured cap fails closed", () => {
    const over = { USE_FAKES: "false", OPENROUTER_API_KEY: "k", ...VOICE };
    for (const bad of ["abc", "0", "-1", "1e999"])
      expect(providersFor(makeEnv({ ...over, AGU_MAX_RUN_USD: bad }).env)).toBeNull();
    expect(providersFor(makeEnv({ ...over, AGU_MAX_RUN_USD: "" }).env)!.maxCostUsd).toBe(0.05); // empty counts as unset
    expect(providersFor(makeEnv(over).env)!.maxCostUsd).toBe(0.05);
  });
});

describe("a follow-up voiced by Gemini and timed by Whisper (mocked)", () => {
  it("stores wav audio in R2 and links it", async () => {
    const wav = makeWav(new Uint8Array(24_000 * 2 * 3), 24_000); // 3 s of silence
    let bin = "";
    for (const b of wav) bin += String.fromCharCode(b);
    let spoken = "";
    const gemini = (async (_url: string, init: RequestInit) => {
      spoken = JSON.parse(String(init.body)).input[0].content[0].text;
      return Response.json({
        steps: [{ content: [{ type: "audio", mime_type: "audio/wav", data: btoa(bin) }] }],
        usage: { total_input_tokens: 10, total_output_tokens: 75 },
      });
    }) as unknown as typeof fetch;
    // Whisper stand-in: it "hears" exactly the words that were spoken, 0.1 s apart.
    const aligner: Aligner = {
      identity: "fake-whisper",
      async transcribeWords() {
        return [...spoken.matchAll(/\S+/g)].map((m, i) => ({ word: m[0], start: i * 0.1, end: i * 0.1 + 0.09 }));
      },
    };
    const { env, r2 } = makeEnv({ USE_FAKES: "false", ...VOICE });
    const id = "22222222-2222-2222-2222-222222222222";
    await env.DB.prepare("INSERT INTO questions (id, text, part, second) VALUES (?, ?, 1, 0)")
      .bind(id, "How does the loop work?")
      .run();
    const p = fakeProviders();
    const direct: StepRunner = (_n, fn) => fn();
    await processQuestion(env, id, direct, {
      model: p.model,
      search: p.search,
      tts: new AlignedTts(
        new GeminiTts({ apiKey: "test-key-not-real", voice: "Sulafat", fetch: gemini }),
        aligner,
        "en",
      ),
      curated: [{ id: "post", text: readFileSync("content/stand-in/source.md", "utf8") }],
    });
    const part = JSON.parse((await env.DB.prepare("SELECT json FROM parts").first<{ json: string }>())!.json);
    expect(part.audioUrl).toBe(`/api/audio/${id}.wav`);
    expect(r2.store.has(`followups/${id}.wav`)).toBe(true);
  });
});
