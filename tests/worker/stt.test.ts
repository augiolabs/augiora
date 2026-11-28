import { describe, expect, it } from "vitest";
import { FakeStt, LocalWhisperStt, WHISPER_MODEL, WorkersAiStt, isNoiseTranscript, toBase64 } from "../../worker/stt";
import { providersFor } from "../../worker/fakes";
import { makeEnv } from "./helpers";

function fakeAi(text: unknown) {
  const calls: { model: string; input: any }[] = [];
  const ai = {
    async run(model: string, input: unknown) {
      calls.push({ model, input });
      return { text };
    },
  };
  return { ai: ai as unknown as Ai, calls };
}

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("WorkersAiStt", () => {
  it("sends base64 audio to whisper-large-v3-turbo with voice activity filtering", async () => {
    const { ai, calls } = fakeAi(" What is MCP? ");
    const text = await new WorkersAiStt(ai).transcribe(bytes("webm-bytes"), "audio/webm;codecs=opus");
    expect(text).toBe("What is MCP?");
    expect(WHISPER_MODEL).toBe("@cf/openai/whisper-large-v3-turbo");
    expect(calls[0]!.model).toBe(WHISPER_MODEL);
    expect(calls[0]!.input).toMatchObject({ audio: btoa("webm-bytes"), task: "transcribe", vad_filter: true });
  });

  it.each([
    "",
    "  ",
    "Thank you.",
    "you",
    "You",
    "Thanks for watching!",
    "Thank you. Thank you.",
    "[Music]",
    "(silence)",
    "...",
    "Bye.",
  ])("treats the noise transcript %j as empty", async (noise) => {
    expect(await new WorkersAiStt(fakeAi(noise).ai).transcribe(bytes("x"), "audio/mp4")).toBe("");
  });

  it("keeps real questions that contain those words", () => {
    expect(isNoiseTranscript("Thank you, but how do I install it?")).toBe(false);
    expect(isNoiseTranscript("Can you explain hooks?")).toBe(false);
  });

  it("treats a missing text field as empty", async () => {
    expect(await new WorkersAiStt(fakeAi(undefined).ai).transcribe(bytes("x"), "audio/mp4")).toBe("");
  });
});

describe("LocalWhisperStt (mocked fetch)", () => {
  function fakeFetch(res: Response) {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return res;
    }) as unknown as typeof fetch;
    return { f, calls };
  }

  it("posts the raw audio with its content type and returns the trimmed text", async () => {
    const { f, calls } = fakeFetch(Response.json({ text: " What is a hook? " }));
    const audio = bytes("webm-bytes");
    const text = await new LocalWhisperStt("http://127.0.0.1:8792/transcribe", f).transcribe(
      audio,
      "audio/webm;codecs=opus",
    );
    expect(text).toBe("What is a hook?");
    expect(calls[0]!.url).toBe("http://127.0.0.1:8792/transcribe");
    expect(calls[0]!.init).toMatchObject({
      method: "POST",
      headers: { "content-type": "audio/webm;codecs=opus" },
      body: audio,
    });
  });

  it("treats a noise transcript as empty", async () => {
    expect(
      await new LocalWhisperStt("http://x/t", fakeFetch(Response.json({ text: "Thank you." })).f).transcribe(
        bytes("x"),
        "audio/mp4",
      ),
    ).toBe("");
  });

  it("throws when the server fails", async () => {
    const stt = new LocalWhisperStt("http://x/t", fakeFetch(new Response("no", { status: 500 })).f);
    await expect(stt.transcribe(bytes("x"), "audio/mp4")).rejects.toThrow(/500/);
  });
});

describe("toBase64", () => {
  it("matches btoa for every byte value and for buffers larger than one chunk", () => {
    const all = new Uint8Array(70_000).map((_, i) => i % 256);
    let bin = "";
    for (const b of all) bin += String.fromCharCode(b);
    expect(toBase64(all)).toBe(btoa(bin));
  });
});

describe("providersFor stt", () => {
  it("uses Workers AI when the AI binding exists and USE_FAKES is off, else the fake", () => {
    const ai = fakeAi("x").ai;
    const live = { USE_FAKES: "false", AI: ai, OPENROUTER_API_KEY: "test-key-not-real", GEMINI_API_KEY: "k" };
    expect(providersFor(makeEnv(live).env)!.stt).toBeInstanceOf(WorkersAiStt);
    expect(providersFor(makeEnv(live).env)!.kinds.stt).toBe("workers-ai");
    expect(providersFor(makeEnv({ AI: ai }).env)!.stt).toBeInstanceOf(FakeStt);
  });

  it("uses the local whisper when LOCAL_STT_URL is set, over the AI binding, but not under USE_FAKES", () => {
    const over = {
      AI: fakeAi("x").ai,
      LOCAL_STT_URL: "http://127.0.0.1:8792/transcribe",
      OPENROUTER_API_KEY: "test-key-not-real",
      GEMINI_API_KEY: "k",
    };
    const live = providersFor(makeEnv({ ...over, USE_FAKES: "false" }).env)!;
    expect(live.stt).toBeInstanceOf(LocalWhisperStt);
    expect(live.kinds.stt).toBe("local-whisper");
    expect(providersFor(makeEnv({ ...over, USE_FAKES: "true" }).env)!.stt).toBeInstanceOf(FakeStt);
  });

  it("does not count the AI binding alone as configured, since wrangler config always has it", () => {
    expect(providersFor(makeEnv({ USE_FAKES: "false", AI: fakeAi("x").ai }).env)).toBeNull();
  });
});
