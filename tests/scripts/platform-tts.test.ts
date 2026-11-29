import { describe, expect, it } from "vitest";
import { PlatformTts } from "../../scripts/platform-tts";

const VOICE = { id: "Kore", style: "Clear.", model: "gemini-3.8-flash-tts" };
// Built at runtime: a token-shaped literal in the source would trip the secret scan.
const TOKEN = ["augio", "0123456789abcdef", "test"].join("_");

describe("PlatformTts", () => {
  it("sends the text, language and voice with the token, and decodes the audio", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Response.json({
        mime: "audio/wav",
        durationSec: 1.5,
        words: [{ word: "Hi", start: 0, end: 0.4, charStart: 0, charEnd: 2 }],
        audio: btoa("RIFF...."),
      });
    }) as unknown as typeof fetch;
    const tts = new PlatformTts({
      api: "https://pr-41.augiora.com/",
      token: TOKEN,
      language: "en",
      voice: VOICE,
      fetch: fetchFn,
    });
    const r = await tts.synthesize("Hi");
    expect(seen[0]!.url).toBe("https://pr-41.augiora.com/api/creator/speak");
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ text: "Hi", language: "en", voice: VOICE });
    expect(new TextDecoder().decode(r.audio)).toBe("RIFF....");
    expect(r).toMatchObject({ mime: "audio/wav", durationSec: 1.5 });
    expect(tts.identity).not.toContain(TOKEN);
  });

  it("names the server's reason on failure, never the token", async () => {
    const fetchFn = (async () =>
      Response.json(
        { error: "invalid", errors: ["voice.model must be x"] },
        { status: 400 },
      )) as unknown as typeof fetch;
    const tts = new PlatformTts({ api: "https://x.test", token: TOKEN, language: "en", voice: VOICE, fetch: fetchFn });
    const err = await tts.synthesize("Hi").catch((e: Error) => e);
    expect((err as Error).message).toBe("speak: HTTP 400: voice.model must be x");
    expect((err as Error).message).not.toContain(TOKEN);
  });
});
