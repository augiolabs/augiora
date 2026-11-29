import type { PhotoSource, TimedPart } from "../src/scene/types";
import type { ApiDeps } from "./api";
import { contextOf, MAX_JSON_BYTES, readCapped, validText } from "./ask-shared";
import { versionPrefix } from "./augio";
import { getLiveAugio, type LiveAugio } from "./augios";
import type { Env } from "./env";
import { providersFor } from "./fakes";
import { MAX_AUDIO_BYTES, augioLimitsFrom, limitsFrom, releaseMany, reserveMany, utcDay, visitorKey } from "./limits";
import { serveObject } from "./range";
import { issueSession, verifySession } from "./session";
import { humanCheck } from "./turnstile";

/**
 * The public side of one augio, `/api/a/<handle>/<slug>/...`: its main thread, a private reading session, and follow-ups.
 * A reader is anonymous: a signed session token (bound to this augio) is what keeps their follow-ups theirs.
 */
const ROUTE = /^\/api\/a\/([a-z0-9-]{2,40})\/([a-z0-9-]{2,40})(\/.*)?$/;
const AUDIO_TYPES: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", bin: "application/octet-stream" };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const notFound = () => json({ error: "not_found" }, 404);

type Feed = { version: number; parts: TimedPart[]; photos: Record<string, PhotoSource> };

/** The live version's compiled main thread, written by publish. */
async function readFeed(env: Env, a: LiveAugio): Promise<Feed | null> {
  const obj = await env.AUDIO.get(`${versionPrefix(a.creatorId, a.slug, a.version)}feed.json`);
  if (!obj) return null;
  try {
    return (await obj.json()) as Feed;
  } catch {
    return null;
  }
}

const lastMain = (feed: Feed): number => feed.parts.reduce((m, p) => Math.max(m, p.n), 0);

/** The session's follow-ups, numbered after the live main thread so a republish with more parts never collides with them. */
async function followups(env: Env, a: LiveAugio, sid: string, mainLast: number): Promise<TimedPart[]> {
  const { results } = await env.DB.prepare("SELECT n, json FROM parts WHERE augio_id = ? AND session_id = ? ORDER BY n")
    .bind(a.id, sid)
    .all<{ n: number; json: string }>();
  return results.map((r) => ({ ...(JSON.parse(r.json) as TimedPart), n: mainLast + r.n }));
}

async function sessionOf(req: Request, env: Env, a: LiveAugio, now: Date): Promise<string | null> {
  const token = req.headers.get("x-agu-session");
  if (!token) return null;
  return (await verifySession(env, a.id, token, now))?.sid ?? null;
}

export async function handleAugio(req: Request, env: Env, deps: ApiDeps = {}): Promise<Response> {
  const m = ROUTE.exec(new URL(req.url).pathname);
  if (!m) return notFound();
  const [, handle, slug, rest = ""] = m;
  const live = await getLiveAugio(env.DB, handle!, slug!);
  if (!live) return notFound();
  const now = (deps.now ?? (() => new Date()))();
  const method = req.method;

  if (method === "GET" && (rest === "" || rest === "/feed")) return readAugio(req, env, live, now, rest === "");
  if (method === "POST" && rest === "/session") return startSession(req, env, live, deps, now);
  if (method === "POST" && rest === "/ask") return ask(req, env, live, deps, now);
  const status = /^\/ask\/([\w-]{1,64})$/.exec(rest);
  if (method === "GET" && status) return askStatus(req, env, live, status[1]!, now);
  const audio = /^\/audio\/([0-9a-f-]{36})\.(wav|mp3|bin)$/.exec(rest);
  if (method === "GET" && audio) return serveFollowupAudio(req, env, live, audio[1]!, audio[2]!);
  return notFound();
}

async function readAugio(req: Request, env: Env, a: LiveAugio, now: Date, full: boolean): Promise<Response> {
  const feed = await readFeed(env, a);
  if (!feed) return json({ error: "unavailable" }, 500);
  const sid = await sessionOf(req, env, a, now);
  const parts = [...feed.parts, ...(sid ? await followups(env, a, sid, lastMain(feed)) : [])];
  if (!full) return json({ parts });
  return json({
    config: {
      title: a.config.title,
      language: a.config.language,
      version: a.version,
      creator: a.creatorName,
      ...(a.config.theme ? { theme: a.config.theme } : {}),
    },
    parts,
    photos: feed.photos ?? {},
  });
}

async function startSession(req: Request, env: Env, a: LiveAugio, deps: ApiDeps, now: Date): Promise<Response> {
  if (!(await humanCheck(req, env, deps.fetch ?? fetch))) return json({ error: "turnstile" }, 403);
  return json({ token: await issueSession(env, a.id, now) });
}

async function ask(req: Request, env: Env, a: LiveAugio, deps: ApiDeps, now: Date): Promise<Response> {
  const sid = await sessionOf(req, env, a, now);
  if (!sid) return json({ error: "session" }, 401);
  // Fail before any count is spent when the real voice or model is not set up.
  const providers = providersFor(env, {
    language: a.config.language,
    voice: a.config.voice.id,
    style: a.config.voice.style,
    model: a.config.voice.model,
  });
  if (!providers) return json({ error: "not_configured" }, 503);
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
  if (!(await humanCheck(req, env, deps.fetch ?? fetch))) return json({ error: "turnstile" }, 403);

  // Counting starts only after Turnstile succeeded. Every scope is spent or none.
  const day = utcDay(now);
  const visitor = await visitorKey(env, ip, day);
  const base = limitsFrom(env);
  const per = augioLimitsFrom(env);
  const scopes = [
    { scope: visitor, limit: base.visitor },
    { scope: `sess:${sid}`, limit: per.session },
    { scope: `aug:${a.id}`, limit: per.augio },
    { scope: `cre:${a.creatorId}`, limit: per.creator },
    { scope: "global", limit: base.global },
  ];
  const r = await reserveMany(env.DB, day, scopes);
  if (!r.ok) return json({ error: "back_tomorrow" }, 429);
  const spent = scopes.map((s) => s.scope);

  try {
    if (audio) {
      const stt = deps.stt ?? providers.stt;
      text = validText(
        await stt.transcribe(
          audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer,
          req.headers.get("content-type") ?? "",
          a.config.language,
        ),
      );
      if (text === null) {
        await releaseMany(env.DB, day, spent);
        return json({ error: "bad_text" }, 400);
      }
    }
    const id = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO questions (id, text, part, second, augio_id, session_id, version) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, text, ctx.part, ctx.second, a.id, sid, a.version)
      .run();
    try {
      await env.WORKFLOW.create({ id, params: { id } });
    } catch (e) {
      await env.DB.prepare("UPDATE questions SET status = 'failed' WHERE id = ?").bind(id).run();
      throw e;
    }
    return json({ id }, 202);
  } catch {
    await releaseMany(env.DB, day, spent);
    return json({ error: "unavailable" }, 500);
  }
}

/** A question's status, to the session that asked it and nobody else (anyone else gets the same 404 as for an unknown id). */
async function askStatus(req: Request, env: Env, a: LiveAugio, id: string, now: Date): Promise<Response> {
  const sid = await sessionOf(req, env, a, now);
  if (!sid) return notFound();
  const q = await env.DB.prepare(
    "SELECT status, refusal, part_n, steps FROM questions WHERE id = ? AND augio_id = ? AND session_id = ?",
  )
    .bind(id, a.id, sid)
    .first<{ status: string; refusal: string | null; part_n: number | null; steps: string | null }>();
  if (!q) return notFound();
  let part: number | undefined;
  if (q.part_n !== null) {
    const feed = await readFeed(env, a);
    part = (feed ? lastMain(feed) : 0) + q.part_n;
  }
  return json({
    id,
    status: q.status,
    ...(q.refusal ? { message: q.refusal } : {}),
    ...(part !== undefined ? { part } : {}),
    ...(q.steps ? { steps: JSON.parse(q.steps) } : {}),
  });
}

/**
 * Follow-up audio is fetched by an `<audio>` element, which cannot send a session header, so the unguessable question id
 * (a random UUID) is the capability; the file lives under its session's folder and is found through the question row.
 */
async function serveFollowupAudio(req: Request, env: Env, a: LiveAugio, id: string, ext: string): Promise<Response> {
  const q = await env.DB.prepare("SELECT session_id FROM questions WHERE id = ? AND augio_id = ?")
    .bind(id, a.id)
    .first<{ session_id: string }>();
  if (!q) return notFound();
  return serveObject(req, env.AUDIO, `augios/${a.creatorId}/${a.slug}/followups/${q.session_id}/${id}.${ext}`, {
    "content-type": AUDIO_TYPES[ext]!,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
  });
}
