import { runAgent } from "../src/agent/loop";
import type { ModelProvider, SearchProvider, StepRunner } from "../src/agent/types";
import { compilePart } from "../src/scene/compile";
import { parseNarration } from "../src/scene/narration";
import type { AuthoredPart, PhotoSource, TimedPart } from "../src/scene/types";
import type { TtsProvider } from "../src/tts/types";
import { aiLine, withAiLine } from "./ai-line";
import { versionPrefix } from "./augio";
import type { Env } from "./env";
import { curatedFor } from "./content";
import { providersFor, type VoiceConfig } from "./fakes";
import { mainPartsStrict, photoLibrary } from "./feed";
import type { AugioConfig } from "./publish-compile";
import { clipFiles, noteFiles, readerContext, threadFiles, threadOf, type ThreadPart } from "./reader";
import type { FollowupClip } from "../src/scene/clip";
import { KNOWLEDGE_PATH } from "../src/knowledge/validate";
import { loadKnowledge } from "./knowledge";

/** Cloudflare Workflows persists at most 1 MiB (2^20 bytes) per step result; stay clearly under it. */
export const MAX_STEP_BYTES = 900_000;

export class StepTooLargeError extends Error {
  constructor(name: string, bytes: number) {
    super(`step ${name} produced ${bytes} bytes, over the ${MAX_STEP_BYTES} byte limit`);
    this.name = "StepTooLargeError";
  }
}

/** Rejects a step result that the platform could refuse to persist. */
export function guardSteps(step: StepRunner): StepRunner {
  return (name, fn) =>
    step(name, async () => {
      const out = await fn();
      const bytes = new TextEncoder().encode(JSON.stringify(out) ?? "").length;
      if (bytes > MAX_STEP_BYTES) throw new StepTooLargeError(name, bytes);
      return out;
    });
}

export type PipelineDeps = {
  model: ModelProvider;
  search: SearchProvider;
  tts: TtsProvider;
  curated: { id: string; text: string }[];
  maxCostUsd?: number;
};

/** Builds the question's providers; for an augio, `cfg` is its own language and voice. */
export type PipelineDepsFactory = (cfg?: VoiceConfig) => PipelineDeps;

/**
 * Resolves the question's providers and curated content; throws when either is missing, so the caller fails the question.
 * An augio's curated notes come from its version in storage instead (`loadAugioContext`), so this default is only for the single-augio mode.
 */
export function pipelineDeps(env: Env, cfg?: VoiceConfig): PipelineDeps {
  const p = providersFor(env, cfg);
  if (!p) throw new Error("no providers configured");
  console.log("agu providers", JSON.stringify(p.kinds));
  return {
    model: p.model,
    search: p.search,
    tts: p.tts,
    curated: cfg ? [] : curatedFor(env),
    ...(p.maxCostUsd !== undefined ? { maxCostUsd: p.maxCostUsd } : {}),
  };
}

/** Everything one augio version gives a follow-up: its notes, its main thread, its photo library, its voice settings and where its main thread ends. */
export type AugioContext = {
  curated: { id: string; text: string }[];
  /** Absent in a context step cached before the thread was loaded (a Workflow replayed across this deploy). */
  thread?: ThreadPart[];
  /** The recordings the creator opened to follow-ups (feed.json `clips`), with media URLs and timelines. */
  clips?: Record<string, FollowupClip>;
  photos: Record<string, PhotoSource>;
  config: AugioConfig;
  handle: string;
  slug: string;
  creatorId: string;
  creatorName: string;
  mainLast: number;
  /** The version holds a knowledge bundle (`knowledge.json`); absent in a context cached before bundles existed. */
  hasKnowledge?: boolean;
};

const contexts = new Map<string, AugioContext>();
const MAX_CACHED_CONTEXTS = 20;

/** Reads a published version's notes (`curated/*.md`) and feed.json from storage; cached per isolate, since a version never changes. */
export async function loadAugioContext(env: Env, augioId: string, version: number): Promise<AugioContext> {
  const key = `${augioId}:${version}`;
  const hit = contexts.get(key);
  if (hit) return hit;
  const row = await env.DB.prepare(
    `SELECT a.slug, a.creator_id, c.name, c.handle, v.config FROM augios a
     JOIN creators c ON c.id = a.creator_id
     JOIN augio_versions v ON v.augio_id = a.id
     WHERE a.id = ? AND v.version = ? AND v.status = 'published'`,
  )
    .bind(augioId, version)
    .first<{ slug: string; creator_id: string; name: string; handle: string; config: string }>();
  if (!row) throw new Error(`augio ${augioId} has no published version ${version}`);
  const prefix = versionPrefix(row.creator_id, row.slug, version);
  const listed = await env.AUDIO.list({ prefix: `${prefix}curated/`, limit: 1000 });
  const curated = await Promise.all(
    listed.objects
      .filter((o) => /^[^/]+\.md$/.test(o.key.slice(prefix.length + "curated/".length)))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map(async (o) => ({
        id: o.key.slice(prefix.length + "curated/".length, -".md".length),
        text: await (await env.AUDIO.get(o.key))!.text(),
      })),
  );
  const feedObj = await env.AUDIO.get(`${prefix}feed.json`);
  if (!feedObj) throw new Error(`version ${version} of augio ${augioId} has no feed.json`);
  const feed = (await feedObj.json()) as {
    parts: TimedPart[];
    photos?: Record<string, PhotoSource>;
    clips?: Record<string, FollowupClip>;
  };
  const ctx: AugioContext = {
    curated,
    thread: threadOf(feed.parts),
    ...(feed.clips ? { clips: feed.clips } : {}),
    photos: feed.photos ?? {},
    config: JSON.parse(row.config) as AugioConfig,
    handle: row.handle,
    slug: row.slug,
    creatorId: row.creator_id,
    creatorName: row.name,
    mainLast: feed.parts.reduce((m, p) => Math.max(m, p.n), 0),
    hasKnowledge: (await env.AUDIO.head(`${prefix}${KNOWLEDGE_PATH}`)) !== null,
  };
  if (contexts.size >= MAX_CACHED_CONTEXTS) contexts.delete(contexts.keys().next().value!);
  contexts.set(key, ctx);
  return ctx;
}

/** Rough price of Gemini TTS per spoken character, for the spend log only; the prepaid balance is the real cap. */
export const TTS_USD_PER_CHAR = 0.00003;

function audioKind(b: Uint8Array): { ext: string; mime: string } {
  const tag = String.fromCharCode(...b.slice(0, 4));
  if (tag === "RIFF") return { ext: "wav", mime: "audio/wav" };
  if (tag.startsWith("ID3") || b[0] === 0xff) return { ext: "mp3", mime: "audio/mpeg" };
  return { ext: "bin", mime: "application/octet-stream" };
}

/** `part` and `second` are where the player says the reader paused; absent in a step cached before they were loaded. */
type Loaded = {
  text: string;
  augioId: string;
  sessionId: string;
  version: number | null;
  part?: number;
  second?: number;
};

/**
 * Runs one question: every model and tool call is its own step, so a retried Workflow replays cached results.
 * The part number is assigned only in the last step, by one D1 statement keyed on the question id.
 * A question of an augio (its row has an `augio_id`) runs on that version's notes and photos, in its voice and language,
 * with the spoken AI line; the single-augio mode (no `augio_id`) is unchanged.
 */
export async function processQuestion(
  env: Env,
  id: string,
  rawStep: StepRunner,
  deps: PipelineDeps | PipelineDepsFactory,
): Promise<void> {
  const step = guardSteps(rawStep);
  try {
    const q: Loaded = await step("load", async () => {
      const row = await env.DB.prepare(
        "SELECT text, augio_id, session_id, version, part, second FROM questions WHERE id = ?",
      )
        .bind(id)
        .first<{
          text: string;
          augio_id: string;
          session_id: string;
          version: number | null;
          part: number;
          second: number;
        }>();
      if (!row) throw new Error(`question ${id} not found`);
      return {
        text: row.text,
        augioId: row.augio_id,
        sessionId: row.session_id,
        version: row.version,
        part: row.part,
        second: row.second,
      };
    });
    const text = q.text;
    const inAugio = q.augioId !== "";
    let ctx: AugioContext | undefined;
    if (inAugio) {
      if (q.version === null) throw new Error(`question ${id} of augio ${q.augioId} has no version`);
      const version = q.version;
      ctx = await step("context", () => loadAugioContext(env, q.augioId, version));
    }
    // Resolved inside the try, so a missing setup marks the question failed instead of leaving it pending with its quota spent.
    const cfg: VoiceConfig | undefined = ctx && {
      language: ctx.config.language,
      voice: ctx.config.voice.id,
      style: ctx.config.voice.style,
      model: ctx.config.voice.model,
    };
    const d = typeof deps === "function" ? deps(cfg) : deps;
    const photos = ctx ? ctx.photos : await step("photos", () => photoLibrary(env));
    const files = ctx
      ? [...noteFiles(ctx.curated), ...threadFiles(ctx.thread ?? []), ...clipFiles(ctx.clips)]
      : noteFiles(d.curated);
    // Only an augio question has a reading session; legacy questions all share an empty one, so they get no history.
    const reader =
      ctx && q.sessionId !== ""
        ? await step("reader", () => readerContext(env, { ...q, id }, ctx!.thread ?? [], ctx!.mainLast))
        : undefined;
    // Only the count is a step result; the text loads inside the first tool step that reads the tree.
    const version = q.version ?? 0;
    const load = () => loadKnowledge(env, ctx!.creatorId, ctx!.slug, version);
    const knowledge = ctx?.hasKnowledge
      ? { count: (await step("knowledge", async () => ({ files: (await load()).length }))).files, load }
      : undefined;
    const result = await runAgent(
      {
        question: text,
        files,
        photos,
        ...(reader ? { reader } : {}),
        ...(knowledge ? { knowledge } : {}),
        ...(ctx?.clips ? { clips: ctx.clips } : {}),
      },
      {
        model: d.model,
        search: d.search,
        stepRunner: step,
        ...(d.maxCostUsd !== undefined ? { maxCostUsd: d.maxCostUsd } : {}),
      },
    );
    const steps = JSON.stringify(result.events.map((e) => e.tool));
    const modelUsd = result.usage.cost ?? 0;

    if (result.kind === "refusal") {
      await step("record-refusal", async () => {
        const update = env.DB.prepare(
          "UPDATE questions SET status = 'refused', refusal = ?, steps = ? WHERE id = ?",
        ).bind(result.message, steps, id);
        if (ctx)
          await env.DB.batch([spendStatement(env, ctx, q.augioId, id, "model", result.usage.calls, modelUsd), update]);
        else await update.run();
        return true;
      });
      return;
    }
    // Every generated part is a follow-up, so the player labels it, even when the model omitted the metadata. The player
    // shows `followup.question` as what the reader asked, so it is always their own words, never the model's.
    const part: AuthoredPart = {
      ...result.part,
      followup: { research: false, sources: [], ...result.part.followup, question: text },
    };
    if (ctx)
      await step("publish", () =>
        publishAugio(env, id, part, steps, d.tts, ctx, q.augioId, q.sessionId, modelUsd, result.usage.calls),
      );
    else await step("publish", () => publish(env, id, part, steps, d.tts, photos));
  } catch (e) {
    await rawStep("mark-failed", async () => {
      await env.DB.prepare("UPDATE questions SET status = 'failed' WHERE id = ? AND status = 'pending'").bind(id).run();
      return true;
    });
    throw e;
  }
}

/** One idempotent spend row (question id and kind are unique, so a retried step logs nothing twice). */
function spendStatement(
  env: Env,
  ctx: AugioContext,
  augioId: string,
  questionId: string,
  kind: "model" | "tts",
  units: number,
  usd: number,
) {
  return env.DB.prepare(
    "INSERT OR IGNORE INTO spend_log (creator_id, augio_id, question_id, kind, units, usd_estimate) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(ctx.creatorId, augioId, questionId, kind, units, usd);
}

/**
 * Publishes an augio follow-up: the AI line is put into the narration after validation, the voice speaks it, the audio is stored
 * under the asking session, and one statement picks the next number in that session and inserts (a repeat is a no-op).
 * The part's own `n` is stored as main thread length plus its sequence; readers recompute it, so a republish never collides.
 */
async function publishAugio(
  env: Env,
  id: string,
  part: AuthoredPart,
  steps: string,
  tts: TtsProvider,
  ctx: AugioContext,
  augioId: string,
  sessionId: string,
  modelUsd: number,
  modelCalls: number,
): Promise<number> {
  const existing = await env.DB.prepare("SELECT n FROM parts WHERE question_id = ?").bind(id).first<{ n: number }>();
  if (!existing) {
    const spoken = { ...part, narration: withAiLine(part.narration, aiLine(ctx.config.language, ctx.creatorName)) };
    // Playback needs only the media, size and marks; the agent's description and timeline stay out of the stored part.
    const sources = Object.fromEntries(
      Object.entries(ctx.clips ?? {}).map(([name, { kind: _k, description: _d, timeline: _t, ...source }]) => [
        name,
        source,
      ]),
    );
    const { timed, audio } = await compilePart(spoken, tts, 0, "", sources, ctx.photos);
    const kind = audioKind(audio);
    await env.AUDIO.put(`augios/${ctx.creatorId}/${ctx.slug}/followups/${sessionId}/${id}.${kind.ext}`, audio, {
      httpMetadata: { contentType: kind.mime },
    });
    timed.audioUrl = `/api/a/${ctx.handle}/${ctx.slug}/audio/${id}.${kind.ext}`;
    const chars = parseNarration(spoken.narration).spoken.length;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO parts (augio_id, session_id, n, question_id, json) SELECT ?1, ?2, x.n, ?3, json_set(?4, '$.n', ?5 + x.n) FROM (SELECT COALESCE(MAX(n), 0) + 1 AS n FROM parts WHERE augio_id = ?1 AND session_id = ?2) x",
      ).bind(augioId, sessionId, id, JSON.stringify(timed), ctx.mainLast),
      spendStatement(env, ctx, augioId, id, "model", modelCalls, modelUsd),
      spendStatement(env, ctx, augioId, id, "tts", chars, chars * TTS_USD_PER_CHAR),
    ]);
  }
  await env.DB.prepare(
    "UPDATE questions SET status = 'done', part_n = (SELECT n FROM parts WHERE question_id = ?1), steps = ?2 WHERE id = ?1",
  )
    .bind(id, steps)
    .run();
  const row = await env.DB.prepare("SELECT n FROM parts WHERE question_id = ?").bind(id).first<{ n: number }>();
  return row!.n;
}

async function publish(
  env: Env,
  id: string,
  part: AuthoredPart,
  steps: string,
  tts: TtsProvider,
  photos: Record<string, PhotoSource>,
): Promise<number> {
  const existing = await env.DB.prepare("SELECT n FROM parts WHERE question_id = ?").bind(id).first<{ n: number }>();
  if (!existing) {
    // Read before the voice is spent: a broken feed must throw here, so the step retries instead of mis-numbering.
    const mainMax = (await mainPartsStrict(env)).reduce((m, p) => Math.max(m, p.n), 0);
    const { timed, audio } = await compilePart(part, tts, 0, "", {}, photos);
    const kind = audioKind(audio);
    const name = `${id}.${kind.ext}`;
    await env.AUDIO.put(`followups/${name}`, audio, { httpMetadata: { contentType: kind.mime } });
    timed.audioUrl = `/api/audio/${name}`;
    // One statement picks the next number and inserts; the unique question_id makes a repeat a no-op.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO parts (n, question_id, json) SELECT x.n, ?1, json_set(?2, '$.n', x.n) FROM (SELECT MAX(?3, COALESCE(MAX(n), 0)) + 1 AS n FROM parts WHERE augio_id = '') x",
      ).bind(id, JSON.stringify(timed), mainMax),
    ]);
  }
  await env.DB.prepare(
    "UPDATE questions SET status = 'done', part_n = (SELECT n FROM parts WHERE question_id = ?1), steps = ?2 WHERE id = ?1",
  )
    .bind(id, steps)
    .run();
  const row = await env.DB.prepare("SELECT n FROM parts WHERE question_id = ?").bind(id).first<{ n: number }>();
  return row!.n;
}
