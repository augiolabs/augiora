import {
  MAX_TOKENS,
  SCOPES,
  authenticate,
  authorize,
  countTokens,
  createToken,
  deleteToken,
  listTokens,
  rollToken,
  setPaused,
  tokenScopes,
  type Principal,
  type Scope,
} from "./auth";
import {
  LIMITS,
  contentTypeFor,
  parseManifest,
  safeFilePath,
  validSlug,
  versionPrefix,
  type VersionFile,
} from "./augio";
import { checkPhotoLicenses } from "./commons";
import type { Env } from "./env";
import { KNOWLEDGE_FILE_BYTES, KNOWLEDGE_PATH, validateKnowledge } from "../src/knowledge/validate";
import type { TtsProvider } from "../src/tts/types";
import { readCapped } from "./ask-shared";
import { speak } from "./speak";
import { loadKnowledge } from "./knowledge";
import { clipShapeError, compileVersion, parseAugioConfig } from "./publish-compile";
import { sessionLabel } from "./session";
import { randomHex } from "./token";

/**
 * The creator API, `/api/creator/...`: a creator's token uploads the files of a version one by one, then publishes it. The
 * Worker checks every file against the manifest, compiles the thread with the uploaded speech, re-checks photo licences and
 * only then makes the version current. Every query is scoped by the token's creator, so another creator's slugs, versions and
 * files answer exactly like missing ones.
 */
export type CreatorDeps = { fetch?: typeof fetch; now?: () => Date; tts?: TtsProvider };

/** Text files (JSON, Markdown) are read into memory by publish, so they are capped far below media. */
export const TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PUBLISH_BODY = 1024 * 1024;
/** Every follow-up reads all of a version's notes into the model's prompt, so their total is capped (cost and context). */
export const MAX_CURATED_BYTES = 200_000;
const SERVER_WRITTEN = new Set(["feed.json"]);
const SHA_RE = /^[0-9a-f]{64}$/;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => json({ error, ...extra }, status);

const isText = (path: string): boolean => path.endsWith(".json") || path.endsWith(".md");

/** Every object under a prefix. R2 may return fewer than `limit` per page (it does when metadata is included), so follow the cursor. */
async function listAll(
  bucket: R2Bucket,
  prefix: string,
  include?: ("customMetadata" | "httpMetadata")[],
): Promise<{ objects: R2Object[]; complete: boolean }> {
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  // A version holds at most LIMITS.files files, so a handful of pages is plenty; more means something is wrong.
  for (let page = 0; page < 20; page++) {
    const r = await bucket.list({
      prefix,
      limit: 1000,
      ...(include ? { include } : {}),
      ...(cursor ? { cursor } : {}),
    });
    objects.push(...r.objects);
    if (!r.truncated) return { objects, complete: true };
    cursor = r.cursor;
  }
  return { objects, complete: false };
}

export async function handleCreator(req: Request, env: Env, deps: CreatorDeps = {}): Promise<Response> {
  const path = new URL(req.url).pathname;
  const m = req.method;
  const put = m === "PUT" ? /^\/api\/creator\/augios\/([^/]+)\/versions\/(\d{1,6})\/files\/(.+)$/.exec(path) : null;
  const publish = m === "POST" ? /^\/api\/creator\/augios\/([^/]+)\/versions\/(\d{1,6})\/publish$/.exec(path) : null;
  const hide = m === "POST" ? /^\/api\/creator\/augios\/([^/]+)\/hide$/.exec(path) : null;
  const questions = m === "GET" ? /^\/api\/creator\/augios\/([^/]+)\/questions$/.exec(path) : null;
  const state = m === "GET" ? /^\/api\/creator\/augios\/([^/]+)\/state$/.exec(path) : null;
  const check = m === "POST" && path === "/api/creator/check";
  const speakCall = m === "POST" && path === "/api/creator/speak";
  const list = m === "GET" && path === "/api/creator/augios";
  const tokenList = m === "GET" && path === "/api/creator/tokens";
  const tokenNew = m === "POST" && path === "/api/creator/tokens";
  const tokenAct = m === "POST" ? /^\/api\/creator\/tokens\/([^/]+)\/(roll|pause|resume)$/.exec(path) : null;
  const tokenDel = m === "DELETE" ? /^\/api\/creator\/tokens\/([^/]+)$/.exec(path) : null;
  if (
    !put &&
    !publish &&
    !hide &&
    !questions &&
    !state &&
    !check &&
    !speakCall &&
    !list &&
    !tokenList &&
    !tokenNew &&
    !tokenAct &&
    !tokenDel
  )
    return fail(404, "not_found");

  const now = deps.now?.() ?? new Date();
  const who = await authenticate(req, env.DB, now);
  if (!who) return fail(401, "unauthorized");
  const need = (scope: Scope) => (authorize(who, scope) ? null : fail(403, "forbidden"));

  if (list) return need("read") ?? listAugios(env, who);
  if (questions) return need("read") ?? readQuestions(env, who, decodeURIComponent(questions[1]!));
  if (state) return need("read") ?? readState(env, who, decodeURIComponent(state[1]!));
  if (check) return need("read") ?? checkFile(req);
  if (speakCall) return need("voice") ?? speak(req, env, who, now, deps.tts);
  if (hide) return need("publish") ?? hideAugio(env, who, decodeURIComponent(hide[1]!));
  if (put) return need("publish") ?? putFile(req, env, who, put[1]!, Number(put[2]), put[3]!);
  if (publish) return need("publish") ?? publishVersion(req, env, who, publish[1]!, Number(publish[2]), deps);
  if (tokenList) return need("tokens") ?? json(await listTokens(env.DB, who.creatorId));
  if (tokenNew) return need("tokens") ?? newTokenFor(req, env, who, now);
  if (tokenAct)
    return need("tokens") ?? tokenAction(env, who, tokenAct[1]!, tokenAct[2] as "roll" | "pause" | "resume");
  return (
    need("tokens") ??
    ((await deleteToken(env.DB, who.creatorId, tokenDel![1]!)) ? json({ ok: true }) : fail(404, "not_found"))
  );
}

async function newTokenFor(req: Request, env: Env, who: Principal, now: Date): Promise<Response> {
  let body: { description?: unknown; scopes?: unknown; days?: unknown };
  try {
    const text = await req.text();
    if (text.length > 4096) return fail(413, "body_too_large");
    body = JSON.parse(text) as typeof body;
  } catch {
    return fail(400, "bad_body");
  }
  if (typeof body !== "object" || body === null) return fail(400, "bad_body");
  const description = body.description ?? "";
  const days = body.days ?? 365;
  const scopes = body.scopes;
  if (typeof description !== "string" || description.length > 80) return fail(400, "bad_description");
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650) return fail(400, "bad_days");
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((s) => !SCOPES.includes(s as Scope)))
    return fail(400, "bad_scopes");
  // A token can only hand out scopes it has itself.
  if (scopes.some((s) => !authorize(who, s as Scope))) return fail(403, "forbidden");
  if ((await countTokens(env.DB, who.creatorId)) >= MAX_TOKENS)
    return fail(409, "too_many_tokens", { message: `at most ${MAX_TOKENS} tokens; delete one first` });
  // A child never outlives the token that made it, so expiry cannot be extended by minting.
  const wanted = now.getTime() + days * 86_400_000;
  const expiresAt = new Date(who.expiresAt === null ? wanted : Math.min(wanted, Date.parse(who.expiresAt)));
  const made = await createToken(env.DB, {
    creatorId: who.creatorId,
    description,
    scopes: scopes as Scope[],
    expiresAt,
    createdBy: who.tokenId,
  });
  return json(made);
}

async function tokenAction(
  env: Env,
  who: Principal,
  id: string,
  action: "roll" | "pause" | "resume",
): Promise<Response> {
  if (action !== "pause") {
    // Rolling hands over a new secret and resuming re-arms a token, so both need the caller to hold every scope the target has.
    const target = await tokenScopes(env.DB, who.creatorId, id);
    if (target === null) return fail(404, "not_found");
    if (target.some((s) => !authorize(who, s))) return fail(403, "forbidden");
  }
  if (action === "roll") {
    const rolled = await rollToken(env.DB, who.creatorId, id);
    return rolled ? json(rolled) : fail(404, "not_found");
  }
  return (await setPaused(env.DB, who.creatorId, id, action === "pause")) ? json({ ok: true }) : fail(404, "not_found");
}

/** The creator's own readers' questions: text, status, time and an anonymised label, never an IP or a session id. */
async function readQuestions(env: Env, who: Principal, slug: string): Promise<Response> {
  if (!validSlug(slug)) return fail(400, "bad_slug");
  const augio = await env.DB.prepare("SELECT id FROM augios WHERE creator_id = ? AND slug = ?")
    .bind(who.creatorId, slug)
    .first<{ id: string }>();
  if (!augio) return fail(404, "not_found");
  const { results } = await env.DB.prepare(
    "SELECT text, status, created_at AS at, session_id FROM questions WHERE augio_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200",
  )
    .bind(augio.id)
    .all<{ text: string; status: string; at: string; session_id: string }>();
  return json(
    await Promise.all(
      results.map(async (q) => ({
        text: q.text,
        status: q.status,
        at: q.at,
        label: q.session_id ? await sessionLabel(env, augio.id, q.session_id) : "",
      })),
    ),
  );
}

async function listAugios(env: Env, who: Principal): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT slug, status, current_version AS version FROM augios WHERE creator_id = ? ORDER BY created_at, slug",
  )
    .bind(who.creatorId)
    .all<{ slug: string; status: string; version: number | null }>();
  return json(results);
}

async function hideAugio(env: Env, who: Principal, slug: string): Promise<Response> {
  if (!validSlug(slug)) return fail(400, "bad_slug");
  const r = await env.DB.prepare("UPDATE augios SET status = 'hidden' WHERE creator_id = ? AND slug = ?")
    .bind(who.creatorId, slug)
    .run();
  return (r.meta.changes ?? 0) === 0 ? fail(404, "not_found") : json({ ok: true });
}

type Opened = { augioId: string } | { response: Response };

/** The augio and version a file may be uploaded to: an open version, or the next number once the last one is published. */
async function openVersion(env: Env, who: Principal, slug: string, version: number): Promise<Opened> {
  let augio = await env.DB.prepare("SELECT id FROM augios WHERE creator_id = ? AND slug = ?")
    .bind(who.creatorId, slug)
    .first<{ id: string }>();
  if (!augio) {
    if (version !== 1) return { response: fail(409, "version_order", { message: "a new augio starts at version 1" }) };
    await env.DB.prepare("INSERT OR IGNORE INTO augios (id, creator_id, slug) VALUES (?, ?, ?)")
      .bind(randomHex(8), who.creatorId, slug)
      .run();
    augio = await env.DB.prepare("SELECT id FROM augios WHERE creator_id = ? AND slug = ?")
      .bind(who.creatorId, slug)
      .first<{ id: string }>();
    if (!augio) return { response: fail(500, "internal") };
  }
  const row = await env.DB.prepare("SELECT status FROM augio_versions WHERE augio_id = ? AND version = ?")
    .bind(augio.id, version)
    .first<{ status: string }>();
  if (row)
    return row.status === "uploading"
      ? { augioId: augio.id }
      : {
          response: fail(409, "version_published", {
            message: `version ${version} is published; upload a new version`,
          }),
        };
  const last = await env.DB.prepare(
    "SELECT version, status FROM augio_versions WHERE augio_id = ? ORDER BY version DESC LIMIT 1",
  )
    .bind(augio.id)
    .first<{ version: number; status: string }>();
  const next = last ? last.version + 1 : 1;
  if (version !== next) return { response: fail(409, "version_order", { message: `the next version is ${next}` }) };
  if (last && last.status !== "published")
    return { response: fail(409, "version_order", { message: `finish version ${last.version} first` }) };
  await env.DB.prepare("INSERT OR IGNORE INTO augio_versions (augio_id, version) VALUES (?, ?)")
    .bind(augio.id, version)
    .run();
  return { augioId: augio.id };
}

async function putFile(
  req: Request,
  env: Env,
  who: Principal,
  slug: string,
  version: number,
  rawPath: string,
): Promise<Response> {
  if (!validSlug(slug)) return fail(400, "bad_slug");
  if (version < 1) return fail(400, "bad_version");
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return fail(400, "bad_path");
  }
  if (safeFilePath(path) === null || SERVER_WRITTEN.has(path)) return fail(400, "bad_path");
  const sha = req.headers.get("x-content-sha256") ?? "";
  if (!SHA_RE.test(sha))
    return fail(400, "bad_sha", { message: "send x-content-sha256: the lowercase hex SHA-256 of the file" });
  const lengthHeader = req.headers.get("content-length") ?? "";
  const size = /^\d{1,15}$/.test(lengthHeader) ? Number(lengthHeader) : NaN;
  if (Number.isNaN(size)) return fail(413, "length_required", { message: "send a Content-Length" });
  const cap = path === KNOWLEDGE_PATH ? KNOWLEDGE_FILE_BYTES : isText(path) ? TEXT_FILE_BYTES : LIMITS.fileBytes;
  if (size > cap) return fail(413, "file_too_large");

  const opened = await openVersion(env, who, slug, version);
  if ("response" in opened) return opened.response;

  const prefix = versionPrefix(who.creatorId, slug, version);
  const key = prefix + path;
  const existing = await listAll(env.AUDIO, prefix);
  const others = existing.objects.filter((o) => o.key !== key);
  if (
    !existing.complete ||
    others.length + 1 > LIMITS.files ||
    others.reduce((n, o) => n + o.size, 0) + size > LIMITS.versionBytes
  ) {
    return fail(413, "version_too_large");
  }
  try {
    // R2 verifies the client's hash while storing, so a corrupted or tampered upload never lands.
    await env.AUDIO.put(key, req.body ?? new Uint8Array(0), {
      sha256: sha,
      httpMetadata: { contentType: contentTypeFor(path)! },
      customMetadata: { sha256: sha },
    });
  } catch (e) {
    if (/checksum|digest|sha-?256/i.test((e as Error).message)) return fail(400, "checksum_mismatch");
    throw e;
  }
  return new Response(null, { status: 204 });
}

async function publishVersion(
  req: Request,
  env: Env,
  who: Principal,
  slug: string,
  version: number,
  deps: CreatorDeps,
): Promise<Response> {
  if (!validSlug(slug)) return fail(400, "bad_slug");
  if (version < 1) return fail(400, "bad_version");
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_PUBLISH_BODY) return fail(413, "body_too_large");
  let manifest: ReturnType<typeof parseManifest>;
  try {
    const text = await req.text();
    if (text.length > MAX_PUBLISH_BODY) return fail(413, "body_too_large");
    manifest = parseManifest((JSON.parse(text) as { manifest?: unknown }).manifest);
  } catch {
    return fail(400, "bad_manifest", { message: "the body must be JSON: { manifest: { files: [...] } }" });
  }
  if (!manifest.ok) return fail(400, "bad_manifest", { message: manifest.error });
  const files = manifest.files;
  if (files.some((f) => SERVER_WRITTEN.has(f.path)))
    return fail(400, "bad_manifest", { message: "feed.json is written by the platform; do not upload it" });

  const augio = await env.DB.prepare("SELECT id FROM augios WHERE creator_id = ? AND slug = ?")
    .bind(who.creatorId, slug)
    .first<{ id: string }>();
  if (!augio) return fail(404, "not_found");
  const row = await env.DB.prepare("SELECT status FROM augio_versions WHERE augio_id = ? AND version = ?")
    .bind(augio.id, version)
    .first<{ status: string }>();
  if (!row) return fail(404, "not_found");
  if (row.status !== "uploading") return fail(409, "version_published");

  // One list call checks every file (size and the hash R2 verified at upload); Workers Free allows few subrequests per request.
  const prefix = versionPrefix(who.creatorId, slug, version);
  const stored = await listAll(env.AUDIO, prefix, ["customMetadata"]);
  if (!stored.complete) return fail(413, "version_too_large");
  const byKey = new Map(stored.objects.map((o) => [o.key, o]));
  const problems = checkUploads(files, prefix, byKey);
  if (problems.length > 0) return fail(422, "upload_incomplete", { errors: problems });
  const notes = files.filter((f) => f.path.startsWith("curated/")).reduce((n, f) => n + f.size, 0);
  if (notes > MAX_CURATED_BYTES)
    return fail(422, "invalid", { errors: [`curated/: the notes total ${notes} bytes, at most ${MAX_CURATED_BYTES}`] });
  const listed = new Set(files.map((f) => prefix + f.path));
  const stray = stored.objects.map((o) => o.key).filter((k) => !listed.has(k));
  if (stray.length > 0) await env.AUDIO.delete(stray);

  if (files.some((f) => f.path === KNOWLEDGE_PATH)) {
    const errors = await checkKnowledge(env, prefix + KNOWLEDGE_PATH);
    if (errors.length > 0) return fail(422, "invalid", { errors: errors.map((e) => `${KNOWLEDGE_PATH}: ${e}`) });
  }

  // The knowledge bundle is large and already checked; compile reads only the version's own JSON files.
  const texts = new Map<string, Uint8Array>();
  await Promise.all(
    files
      .filter((f) => f.path.endsWith(".json") && f.path !== KNOWLEDGE_PATH)
      .map(async (f) => {
        const obj = await env.AUDIO.get(prefix + f.path);
        if (obj) texts.set(f.path, new Uint8Array(await obj.arrayBuffer()));
      }),
  );
  const compiled = await compileVersion({
    handle: who.handle,
    slug,
    version,
    files: texts,
    paths: new Set(files.map((f) => f.path)),
  });
  if (!compiled.ok) return fail(422, "invalid", { errors: compiled.errors });

  const licence = await checkLicences(texts, deps.fetch ?? fetch);
  if (licence.length > 0) return fail(422, "invalid", { errors: licence });

  // R2 first, D1 last: the live version only changes once everything it needs is stored.
  await env.AUDIO.put(prefix + "feed.json", JSON.stringify(compiled.feed), {
    httpMetadata: { contentType: "application/json" },
  });
  const at = (deps.now?.() ?? new Date()).toISOString();
  const [first] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE augio_versions SET status = 'published', config = ?1, manifest = ?2, published_at = ?3 WHERE augio_id = ?4 AND version = ?5 AND status = 'uploading'",
    ).bind(JSON.stringify(compiled.config), JSON.stringify({ files }), at, augio.id, version),
    env.DB.prepare(
      "UPDATE augios SET current_version = ?1, status = 'live' WHERE id = ?2 AND creator_id = ?3 AND (SELECT status FROM augio_versions WHERE augio_id = ?2 AND version = ?1) = 'published'",
    ).bind(version, augio.id, who.creatorId),
  ]);
  if ((first?.meta.changes ?? 0) === 0) return fail(409, "version_published");
  return json({ link: `/${who.handle}/${slug}`, version });
}

/** The stored knowledge bundle's errors, by the same validator the creator CLI runs before uploading. */
async function checkKnowledge(env: Env, key: string): Promise<string[]> {
  const obj = await env.AUDIO.get(key);
  if (!obj) return ["not uploaded"];
  return knowledgeErrors(await obj.text());
}

function knowledgeErrors(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return ["is not valid JSON"];
  }
  const v = validateKnowledge(parsed);
  return v.ok ? [] : v.errors;
}

const CHECKED = [KNOWLEDGE_PATH, "augio.json", "clips/<name>.json"] as const;
const CLIP_JSON = /^clips\/([a-z0-9][a-z0-9-]{0,63})\.json$/;

/**
 * `POST /api/creator/check?path=<file>` with the file as the body: publish's own verdict on one file, in publish's
 * words, before anything is uploaded. An avatar's existence is not checked; publish checks it against the version.
 */
async function checkFile(req: Request): Promise<Response> {
  const path = new URL(req.url).searchParams.get("path") ?? "";
  const clip = CLIP_JSON.exec(path);
  if (path !== KNOWLEDGE_PATH && path !== "augio.json" && !clip)
    return fail(400, "unsupported_path", { message: `check takes ${CHECKED.join(", ")}` });
  const bytes = await readCapped(req, path === KNOWLEDGE_PATH ? KNOWLEDGE_FILE_BYTES : TEXT_FILE_BYTES);
  if (bytes === null) return fail(413, "file_too_large");
  const text = new TextDecoder().decode(bytes);
  if (path === KNOWLEDGE_PATH) {
    const errors = knowledgeErrors(text);
    if (errors.length) return json({ ok: false, errors: errors.map((e) => `${path}: ${e}`) });
    return json(validateKnowledge(JSON.parse(text)));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json({ ok: false, errors: [`${path}: is not valid JSON`] });
  }
  if (clip) {
    // The recording's media are checked at publish, against the version's files.
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return json({ ok: false, errors: [`${path} must be an object`] });
    const meta = parsed as Record<string, unknown>;
    const shape = clipShapeError(meta, path);
    if (shape) return json({ ok: false, errors: [shape] });
    if (meta.name !== clip[1])
      return json({ ok: false, errors: [`${path}: name ${JSON.stringify(meta.name)} does not match the file name`] });
    return json({ ok: true });
  }
  const c = parseAugioConfig(parsed);
  return json(c.ok ? { ok: true } : { ok: false, errors: c.errors.map((e) => `${path}: ${e}`) });
}

/** Each recording of the live version, and whether follow-ups may show it (opted in, with how many timeline moments). */
async function clipState(
  env: Env,
  prefix: string,
  names: string[],
): Promise<{ name: string; followups: "silent" | null; moments: number }[]> {
  const obj = names.length ? await env.AUDIO.get(`${prefix}feed.json`) : null;
  const open = obj ? (((await obj.json()) as { clips?: Record<string, { timeline?: unknown[] }> }).clips ?? {}) : {};
  return names.map((name) => ({
    name,
    followups: open[name] ? "silent" : null,
    moments: open[name]?.timeline?.length ?? 0,
  }));
}

/** What a creator's augio holds right now: the live version's files by kind, and a version still uploading. */
async function readState(env: Env, who: Principal, slug: string): Promise<Response> {
  if (!validSlug(slug)) return fail(400, "bad_slug");
  const augio = await env.DB.prepare(
    "SELECT id, status, current_version AS version FROM augios WHERE creator_id = ? AND slug = ?",
  )
    .bind(who.creatorId, slug)
    .first<{ id: string; status: string; version: number | null }>();
  if (!augio) return fail(404, "not_found");
  const up = await env.DB.prepare(
    "SELECT version FROM augio_versions WHERE augio_id = ? AND status = 'uploading' ORDER BY version DESC LIMIT 1",
  )
    .bind(augio.id)
    .first<{ version: number }>();
  let live: Record<string, unknown> | null = null;
  if (augio.version !== null) {
    const v = await env.DB.prepare(
      "SELECT manifest, published_at FROM augio_versions WHERE augio_id = ? AND version = ? AND status = 'published'",
    )
      .bind(augio.id, augio.version)
      .first<{ manifest: string; published_at: string }>();
    if (v) {
      const files = (JSON.parse(v.manifest) as { files: VersionFile[] }).files;
      const library = (dir: string) =>
        files
          .map((f) => f.path)
          .filter((p) => p.startsWith(dir) && /^[^/]+\.json$/.test(p.slice(dir.length)))
          .map((p) => p.slice(dir.length, -".json".length))
          .sort();
      const notes = files.filter((f) => f.path.startsWith("curated/"));
      const k = files.find((f) => f.path === KNOWLEDGE_PATH);
      live = {
        version: augio.version,
        publishedAt: v.published_at,
        parts: files.filter((f) => /^speech\/part-\d+\.json$/.test(f.path)).length,
        notes: {
          files: notes.map((f) => f.path.slice("curated/".length)).sort(),
          bytes: notes.reduce((n, f) => n + f.size, 0),
        },
        knowledge: k
          ? { files: (await loadKnowledge(env, who.creatorId, slug, augio.version)).length, bytes: k.size }
          : null,
        clips: await clipState(env, versionPrefix(who.creatorId, slug, augio.version), library("clips/")),
        photos: library("photos/"),
      };
    }
  }
  return json({
    slug,
    status: augio.status === "hidden" ? "hidden" : live ? "live" : "unpublished",
    uploading: up?.version ?? null,
    live,
  });
}

/** Each manifest file must be stored with the stated size and the hash R2 verified at upload. */
function checkUploads(files: VersionFile[], prefix: string, byKey: Map<string, R2Object>): string[] {
  const problems: string[] = [];
  for (const f of files) {
    const o = byKey.get(prefix + f.path);
    if (!o) problems.push(`${f.path}: not uploaded`);
    else if (o.size !== f.size) problems.push(`${f.path}: uploaded ${o.size} bytes, the manifest says ${f.size}`);
    else if (o.customMetadata?.sha256 !== f.sha256)
      problems.push(`${f.path}: the uploaded file's hash differs from the manifest`);
  }
  return problems;
}

/**
 * Re-checks every photos/*.json against Commons: the creator's JSON is not trusted for the licence, so each photo's licence
 * must be a free one and must be what the credit shows readers. One request per 50 photos.
 */
async function checkLicences(texts: Map<string, Uint8Array>, fetchFn: typeof fetch): Promise<string[]> {
  const photos: { path: string; title: string; name: string; shown: string }[] = [];
  for (const [path, bytes] of texts) {
    if (!/^photos\/[^/]+\.json$/.test(path)) continue;
    let meta: { title?: unknown; name?: unknown; credit?: { license?: unknown } };
    try {
      meta = JSON.parse(new TextDecoder().decode(bytes)) as typeof meta;
    } catch {
      continue; // compileVersion already reported unreadable JSON
    }
    photos.push({
      path,
      title: meta.title as string,
      name: String(meta.name ?? ""),
      shown: String(meta.credit?.license ?? "")
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  const answers = await checkPhotoLicenses(photos, fetchFn);
  const errors: string[] = [];
  for (const [i, p] of photos.entries()) {
    const a = answers[i]!;
    if (!a.ok) errors.push(`${p.path}: ${a.reason}`);
    else if (a.license.toLowerCase() !== p.shown.toLowerCase())
      errors.push(`${p.path}: the credit shows licence "${p.shown}" but Wikimedia Commons says "${a.license}"`);
  }
  return errors;
}
