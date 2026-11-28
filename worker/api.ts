import type { Env } from "./env";
import { curatedFor } from "./content";
import { followupParts, mainParts } from "./feed";
import { contextOf, MAX_JSON_BYTES, readCapped, validText } from "./ask-shared";
import { MAX_AUDIO_BYTES, limitsFrom, release, reserve, utcDay, visitorKey } from "./limits";
import type { SttProvider } from "./stt";
import { providersFor } from "./fakes";
import { serveObject } from "./range";
import { humanCheck, qaPass } from "./turnstile";

export type ApiDeps = { fetch?: typeof fetch; now?: () => Date; stt?: SttProvider };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export async function handle(req: Request, env: Env, deps: ApiDeps = {}): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (req.method === "GET" && path === "/api/feed") return feed(env);
  if (req.method === "GET" && path === "/api/config") {
    // A QA-pass request gets no site key, so the player shows no widget (like local dev); it is never cached.
    if (qaPass(req, env)) return json({ turnstileSiteKey: "" }, 200, { "cache-control": "no-store", vary: "x-agu-qa" });
    return json({ turnstileSiteKey: env.TURNSTILE_SITEKEY ?? "" }, 200, {
      "cache-control": "public, max-age=300",
      vary: "x-agu-qa",
    });
  }
  if (req.method === "POST" && path === "/api/ask") return ask(req, env, deps);
  const status = /^\/api\/ask\/([\w-]{1,64})$/.exec(path);
  if (req.method === "GET" && status) return askStatus(env, status[1]!);
  const audio = /^\/api\/audio\/([0-9a-f-]{36}\.(?:wav|mp3|bin))$/.exec(path);
  if (req.method === "GET" && audio) return serveAudio(req, env, audio[1]!);
  return json({ error: "not_found" }, 404);
}

async function feed(env: Env): Promise<Response> {
  const parts = [...(await mainParts(env)), ...(await followupParts(env.DB))];
  const version = parts.reduce((m, p) => Math.max(m, p.n), 0);
  return json({ parts, version });
}

async function askStatus(env: Env, id: string): Promise<Response> {
  const q = await env.DB.prepare("SELECT status, refusal, part_n, steps FROM questions WHERE id = ?")
    .bind(id)
    .first<{ status: string; refusal: string | null; part_n: number | null; steps: string | null }>();
  if (!q) return json({ error: "not_found" }, 404);
  return json({
    id,
    status: q.status,
    ...(q.refusal ? { message: q.refusal } : {}),
    ...(q.part_n !== null ? { part: q.part_n } : {}),
    ...(q.steps ? { steps: JSON.parse(q.steps) } : {}),
  });
}

const serveAudio = (req: Request, env: Env, name: string): Promise<Response> =>
  serveObject(req, env.AUDIO, `followups/${name}`);

async function ask(req: Request, env: Env, deps: ApiDeps): Promise<Response> {
  // The question path runs with fakes, or with a real voice configured.
  const providers = providersFor(env);
  if (!providers) return json({ error: "not_configured" }, 503);
  // A bad AGU_SLUG is a config error, not the visitor's; refuse before any quota is spent.
  try {
    curatedFor(env);
  } catch {
    return json({ error: "no_content" }, 503);
  }
  const ctx = contextOf(req);
  if (!ctx) return json({ error: "bad_context" }, 400);

  const isJson = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json");
  let text: string | null = null;
  let audio: Uint8Array | null = null;
  if (isJson) {
    const bytes = await readCapped(req, MAX_JSON_BYTES);
    try {
      text = validText(bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as { text?: unknown }).text : undefined);
    } catch {
      text = null;
    }
    if (text === null) return json({ error: "bad_text" }, 400);
  } else {
    audio = await readCapped(req, MAX_AUDIO_BYTES);
    if (audio === null || audio.length === 0) return json({ error: "bad_audio" }, 400);
  }

  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const doFetch = deps.fetch ?? fetch;
  if (!(await humanCheck(req, env, doFetch))) return json({ error: "turnstile" }, 403);

  // Counting starts only after Turnstile succeeded.
  const day = utcDay((deps.now ?? (() => new Date()))());
  const visitor = await visitorKey(env, ip, day);
  const r = await reserve(env.DB, day, visitor, limitsFrom(env));
  if (!r.ok) return json({ error: "back_tomorrow" }, 429);

  try {
    if (audio) {
      const stt = deps.stt ?? providers.stt;
      text = validText(
        await stt.transcribe(
          audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer,
          req.headers.get("content-type") ?? "",
        ),
      );
      if (text === null) {
        await release(env.DB, day, visitor);
        return json({ error: "bad_text" }, 400);
      }
    }
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO questions (id, text, part, second) VALUES (?, ?, ?, ?)")
      .bind(id, text, ctx.part, ctx.second)
      .run();
    try {
      await env.WORKFLOW.create({ id, params: { id } });
    } catch (e) {
      await env.DB.prepare("UPDATE questions SET status = 'failed' WHERE id = ?").bind(id).run();
      throw e;
    }
    return json({ id }, 202);
  } catch {
    await release(env.DB, day, visitor);
    return json({ error: "unavailable" }, 500);
  }
}
