import type { TtsProvider } from "../src/tts/types";
import type { Principal } from "./auth";
import type { Env } from "./env";
import { providersFor } from "./fakes";
import { releaseMany, reserveMany, utcDay } from "./limits";
import { TTS_USD_PER_CHAR } from "./pipeline";
import { parseAugioConfig } from "./publish-compile";

/**
 * `POST /api/creator/speak` (scope `voice`): the platform voices a creator's script, so a creator never holds a voice
 * key. The same voice and timing code as follow-ups (Gemini TTS timed by Whisper, or the fake voice locally) returns the
 * audio and the word times that `speech/part-N.json` needs. Each call is logged in `spend_log` and counted per creator
 * per day. M3 of docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md, without the voice-design endpoints.
 */
export const MAX_SPEAK_CHARS = 3000;
export const DEFAULT_SPEAK_DAILY_LIMIT = 200;
const MAX_BODY = 16 * 1024;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function speak(req: Request, env: Env, who: Principal, now: Date, tts?: TtsProvider): Promise<Response> {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: "body_too_large" }, 413);
  let body: { text?: unknown; language?: unknown; voice?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return json(
      { error: "bad_body", message: "the body must be JSON: { text, language, voice: { id, style, model } }" },
      400,
    );
  }
  if (typeof body.text !== "string" || body.text.trim() === "")
    return json({ error: "bad_text", message: "text must be a non-empty string" }, 400);
  if (body.text.length > MAX_SPEAK_CHARS)
    return json(
      { error: "text_too_long", message: `text is ${body.text.length} characters, at most ${MAX_SPEAK_CHARS}` },
      413,
    );
  // The same rules as an augio.json's language and voice, so a script voiced here publishes.
  const checked = parseAugioConfig({ title: "speak", language: body.language, voice: body.voice });
  if (!checked.ok) return json({ error: "invalid", errors: checked.errors }, 400);
  const { language, voice } = checked.config;
  const providers = providersFor(env, { language, voice: voice.id, style: voice.style, model: voice.model });
  if (!providers) return json({ error: "not_configured" }, 503);

  const day = utcDay(now);
  const scope = `spk:${who.creatorId}`;
  const limit = Number(env.SPEAK_DAILY_LIMIT) || DEFAULT_SPEAK_DAILY_LIMIT;
  if (!(await reserveMany(env.DB, day, [{ scope, limit }])).ok) return json({ error: "back_tomorrow" }, 429);
  let r: Awaited<ReturnType<TtsProvider["synthesize"]>>;
  try {
    r = await (tts ?? providers.tts).synthesize(body.text);
  } catch (e) {
    await releaseMany(env.DB, day, [scope]);
    return json({ error: "speak_failed", message: e instanceof Error ? e.message : "the voice failed" }, 502);
  }
  await env.DB.prepare("INSERT INTO spend_log (creator_id, kind, units, usd_estimate) VALUES (?, 'speak', ?, ?)")
    .bind(who.creatorId, body.text.length, body.text.length * TTS_USD_PER_CHAR)
    .run();
  return json({ mime: r.mime, durationSec: r.durationSec, words: r.words, audio: toBase64(r.audio) });
}
