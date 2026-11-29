import { describe, expect, test } from "vitest";
import { createToken } from "../../worker/auth";
import { handleCreator } from "../../worker/creator-api";
import type { Env } from "../../worker/env";
import { MAX_SPEAK_CHARS } from "../../worker/speak";
import { makeEnv } from "./helpers";

const NOW = new Date("2026-11-29T10:00:00.000Z");
const VOICE = { id: "Kore", style: "Clear and friendly.", model: "gemini-3.8-flash-tts" };

async function creator(env: Env, scopes: ("read" | "publish" | "voice" | "tokens")[]) {
  await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES ('c1', 'augiolabs', 'Augio Labs')").run();
  return (await createToken(env.DB, { creatorId: "c1", description: "t", scopes, expiresAt: null })).token;
}

const speakReq = (token: string, body: unknown) =>
  new Request("https://x.test/api/creator/speak", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const call = (env: Env, req: Request, tts?: { synthesize: (t: string) => Promise<never> }) =>
  handleCreator(req, env, { now: () => NOW, ...(tts ? { tts } : {}) });

describe("POST /api/creator/speak", () => {
  test("voices text with the platform's voice and returns audio with word timings", async () => {
    const { env } = makeEnv();
    const token = await creator(env, ["voice"]);
    const res = await call(env, speakReq(token, { text: "Hello there, reader.", language: "en", voice: VOICE }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { mime: string; durationSec: number; words: unknown[]; audio: string };
    expect(body.mime).toBe("audio/wav");
    expect(body.durationSec).toBeGreaterThan(0);
    expect(body.words.length).toBe(3);
    expect(atob(body.audio).slice(0, 4)).toBe("RIFF");
    const spent = await env.DB.prepare("SELECT creator_id, kind, units FROM spend_log").all();
    expect(spent.results).toEqual([{ creator_id: "c1", kind: "speak", units: 20 }]);
  });

  test("needs the voice scope", async () => {
    const { env } = makeEnv();
    const token = await creator(env, ["read", "publish"]);
    expect((await call(env, speakReq(token, { text: "Hi.", language: "en", voice: VOICE }))).status).toBe(403);
  });

  test("checks the language and voice as augio.json is checked, and caps the text", async () => {
    const { env } = makeEnv();
    const token = await creator(env, ["voice"]);
    const bad = await call(env, speakReq(token, { text: "Hi.", language: "de", voice: { ...VOICE, model: "x" } }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { errors: string[] }).errors).toEqual([
      "language must be one of en, hu, es",
      "voice.model must be gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts",
    ]);
    const long = await call(
      env,
      speakReq(token, { text: "a".repeat(MAX_SPEAK_CHARS + 1), language: "en", voice: VOICE }),
    );
    expect(long.status).toBe(413);
    const empty = await call(env, speakReq(token, { text: " ", language: "en", voice: VOICE }));
    expect(empty.status).toBe(400);
  });

  test("stops at the creator's daily limit, and a failed voice call does not count", async () => {
    const { env } = makeEnv({ SPEAK_DAILY_LIMIT: "1" });
    const token = await creator(env, ["voice"]);
    const failing = {
      synthesize: async (): Promise<never> => {
        throw new Error("voice down");
      },
    };
    const failed = await call(env, speakReq(token, { text: "Hi.", language: "en", voice: VOICE }), failing);
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as { error: string }).error).toBe("speak_failed");
    expect((await call(env, speakReq(token, { text: "Hi.", language: "en", voice: VOICE }))).status).toBe(200);
    const over = await call(env, speakReq(token, { text: "Hi.", language: "en", voice: VOICE }));
    expect(over.status).toBe(429);
  });

  test("answers 503 before counting when the platform's voice is not set up", async () => {
    const { env } = makeEnv({ USE_FAKES: "" });
    const token = await creator(env, ["voice"]);
    expect((await call(env, speakReq(token, { text: "Hi.", language: "en", voice: VOICE }))).status).toBe(503);
    const counted = await env.DB.prepare("SELECT COUNT(*) AS n FROM daily_counts").first<{ n: number }>();
    expect(counted!.n).toBe(0);
  });
});
