import {
  MAX_MOMENTS,
  webCredit,
  type ClipEvent,
  type ClipLibrary,
  type ClipMeta,
  type FollowupClip,
} from "../src/scene/clip";
import { compilePart } from "../src/scene/compile";
import { parseNarration } from "../src/scene/narration";
import { licenseVerdict, type PhotoMeta } from "../src/scene/photo";
import type { AuthoredPart, ClipSource, PhotoSource, TimedPart } from "../src/scene/types";
import { validatePart } from "../src/scene/validate";
import { validateTheme, type Theme } from "../src/theme/validate";
import type { TtsWord } from "../src/tts/types";
import { mediaUrl } from "./augio";
import { ReplayTts, textSha256, type SpeechFile } from "./replay-tts";

/**
 * The creator-side augio settings that ship with a version's augio.json.
 * `theme` is optional: augios published before the theme schema have none, and the player still paints
 * from the `THEME` constant. When a creator sends one, it is the document `validateTheme` accepted.
 */
export type AugioConfig = {
  title: string;
  language: "en" | "hu" | "es";
  voice: { id: string; style: string; model: string };
  theme?: Theme;
};

export const LANGUAGES = ["en", "hu", "es"] as const;
const VOICE_ID = /^([A-Za-z]{3,20}|voice_[A-Za-z0-9]{6,64})$/;
const VOICE_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A plain file name: no separators, no colon, no dot tricks, so a value cannot escape its folder or pose as a URL. */
function plainName(v: unknown): boolean {
  return (
    typeof v === "string" &&
    v !== "" &&
    !v.includes("/") &&
    !v.includes("\\") &&
    !v.includes(":") &&
    v !== "." &&
    v !== ".."
  );
}

const DECODER = new TextDecoder();

const finitePositive = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
const isHttpUrl = (v: unknown): boolean => typeof v === "string" && /^https?:\/\/[^\s]+$/i.test(v);

/** Why a clip's JSON cannot be used (wrong types would crash compile or draw garbage), or null. The numbers drive layout and camera maths. */
export function clipShapeError(meta: Obj, path: string): string | null {
  if (!finitePositive(meta.width) || !finitePositive(meta.height))
    return `${path}: width and height must be numbers above 0`;
  if (!finitePositive(meta.duration)) return `${path}: duration must be a number above 0`;
  if (meta.kind !== undefined && !["terminal", "browser", "other"].includes(meta.kind as string))
    return `${path}: kind must be terminal, browser or other`;
  if (meta.events !== undefined) {
    if (!Array.isArray(meta.events)) return `${path}: events must be an array of { label, t, rect }`;
    for (const [i, e] of meta.events.entries()) {
      const rectOk =
        isObj(e) &&
        (e.rect === null ||
          (Array.isArray(e.rect) &&
            e.rect.length === 4 &&
            e.rect.every((n) => typeof n === "number" && Number.isFinite(n))));
      if (!isObj(e) || typeof e.label !== "string" || typeof e.t !== "number" || !Number.isFinite(e.t) || !rectOk)
        return `${path}: events[${i}] must be { label: text, t: seconds, rect: [x, y, w, h] or null }`;
    }
  }
  if (meta.followups !== undefined && meta.followups !== "silent")
    return `${path}: followups must be "silent" (a recording shown muted under the AI voice; quotes with sound are not available yet)`;
  if (meta.description !== undefined && (typeof meta.description !== "string" || meta.description.length > 200))
    return `${path}: description must be text of at most 200 characters`;
  if (meta.timeline !== undefined) {
    if (!Array.isArray(meta.timeline) || meta.timeline.length > MAX_MOMENTS)
      return `${path}: timeline must be an array of at most ${MAX_MOMENTS} { from, to, what } moments`;
    for (const [i, m] of meta.timeline.entries()) {
      const at = `${path}: timeline[${i}]`;
      if (
        !isObj(m) ||
        typeof m.from !== "number" ||
        typeof m.to !== "number" ||
        !Number.isFinite(m.from) ||
        !Number.isFinite(m.to)
      )
        return `${at} must be { from: seconds, to: seconds, what: text, file?, lines? }`;
      if (m.from < 0 || m.to <= m.from || m.to > (meta.duration as number) + 0.5)
        return `${at}: from and to must lie inside the recording, from before to`;
      if (typeof m.what !== "string" || m.what.length === 0 || m.what.length > 200)
        return `${at}: what must be text of 1 to 200 characters`;
      if (m.file !== undefined && (typeof m.file !== "string" || m.file.length > 200))
        return `${at}: file must be a path of at most 200 characters`;
      if (m.lines !== undefined && (typeof m.lines !== "string" || !/^\d{1,6}(-\d{1,6})?$/.test(m.lines)))
        return `${at}: lines must look like "40" or "40-52"`;
    }
  }
  if (meta.web !== undefined) {
    const w = meta.web;
    if (!isObj(w) || typeof w.site !== "string" || typeof w.recorded !== "string" || typeof w.urlBar !== "number")
      return `${path}: web must be an object with url, site, recorded and urlBar`;
    if (!isHttpUrl(w.url)) return `${path}: web.url must be an http(s) address`;
  }
  return null;
}

/** Why a photo's JSON cannot be shown, or null. Credit links are shown to readers, so they may only lead to Commons and Creative Commons. */
function photoShapeError(meta: Obj, path: string): string | null {
  if (!finitePositive(meta.width) || !finitePositive(meta.height))
    return `${path}: width and height must be numbers above 0`;
  if (typeof meta.description !== "string") return `${path}: description must be text`;
  if (typeof meta.title !== "string") return `${path}: title must be the Commons file title`;
  const c = meta.credit;
  if (!isObj(c) || typeof c.author !== "string" || typeof c.license !== "string" || typeof c.sourceUrl !== "string")
    return `${path}: credit must be an object with author, license and sourceUrl`;
  if (!/^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^\s]+$/.test(c.sourceUrl))
    return `${path}: credit.sourceUrl must be a Wikimedia Commons file page (https://commons.wikimedia.org/wiki/File:...)`;
  if (
    c.licenseUrl !== undefined &&
    (typeof c.licenseUrl !== "string" ||
      !/^https?:\/\/(creativecommons\.org|commons\.wikimedia\.org)\/[^\s]*$/.test(c.licenseUrl))
  )
    return `${path}: credit.licenseUrl must be on creativecommons.org or commons.wikimedia.org`;
  if (c.source !== "Wikimedia Commons") return `${path}: credit.source must be "Wikimedia Commons"`;
  return null;
}

/** A JSON file of the version, or the error to show the creator; never throws. */
function readJson(
  files: Map<string, Uint8Array>,
  path: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const bytes = files.get(path);
  if (bytes === undefined) return { ok: false, error: `${path} is missing` };
  try {
    return { ok: true, value: JSON.parse(DECODER.decode(bytes)) };
  } catch (e) {
    return { ok: false, error: `${path} is not valid JSON: ${(e as Error).message}` };
  }
}

/** The *.json files directly inside `folder/` (deeper folders are not library entries), sorted for stable errors. */
function jsonChildren(files: Map<string, Uint8Array>, folder: string): { path: string; name: string }[] {
  const prefix = `${folder}/`;
  return [...files.keys()]
    .filter((p) => p.startsWith(prefix) && p.endsWith(".json") && !p.slice(prefix.length).includes("/"))
    .sort()
    .map((path) => ({ path, name: path.slice(prefix.length, -".json".length) }));
}

/**
 * The clip library from clips/*.json, re-implementing scripts/clip.ts loadClips on the upload's Map: a recording
 * whose JSON is broken, whose files are not plain names, or whose media is missing from the version is an error,
 * not a clip. One error per recording, in loadClips' order; pushes errors, never throws.
 */
function loadClipFiles(files: Map<string, Uint8Array>, allPaths: ReadonlySet<string>, errors: string[]): ClipLibrary {
  const clips: ClipLibrary = {};
  for (const { path, name } of jsonChildren(files, "clips")) {
    const raw = readJson(files, path);
    if (!raw.ok) {
      errors.push(raw.error);
      continue;
    }
    if (!isObj(raw.value)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    const meta = raw.value as Partial<ClipMeta>;
    const shape = clipShapeError(raw.value, path);
    if (shape) errors.push(shape);
    else if (meta.name !== name) errors.push(`${path}: name ${JSON.stringify(meta.name)} does not match the file name`);
    else if (typeof meta.mp4 !== "string" || meta.mp4 === "" || typeof meta.poster !== "string" || meta.poster === "")
      errors.push(`${path}: needs mp4 and poster`);
    else if (!plainName(meta.mp4) || (meta.webm !== undefined && !plainName(meta.webm)) || !plainName(meta.poster)) {
      const field = !plainName(meta.mp4) ? "mp4" : meta.webm !== undefined && !plainName(meta.webm) ? "webm" : "poster";
      errors.push(`${path}: ${field} ${JSON.stringify(meta[field])} must be a plain file name, not a path`);
    } else {
      const media = [`clips/${meta.mp4}`, ...(meta.webm ? [`clips/${meta.webm}`] : []), `clips/${meta.poster}`].filter(
        (p) => !allPaths.has(p),
      );
      if (media.length)
        errors.push(`${path}: ${media.join(", ")} ${media.length === 1 ? "is" : "are"} not among the version's files`);
      else clips[name] = meta as ClipMeta;
    }
  }
  return clips;
}

/**
 * The photo library from photos/*.json, re-implementing scripts/photo.ts loadPhotos on the upload's Map: free
 * licences only, credited, both image files present in the version. One error per photo, in loadPhotos' order.
 */
function loadPhotoFiles(
  files: Map<string, Uint8Array>,
  allPaths: ReadonlySet<string>,
  errors: string[],
): Record<string, PhotoMeta> {
  const photos: Record<string, PhotoMeta> = {};
  for (const { path, name } of jsonChildren(files, "photos")) {
    const raw = readJson(files, path);
    if (!raw.ok) {
      errors.push(raw.error);
      continue;
    }
    if (!isObj(raw.value)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    const meta = raw.value as unknown as PhotoMeta;
    const lic = licenseVerdict(meta.credit?.license);
    const shape = photoShapeError(raw.value, path);
    if (shape) errors.push(shape);
    else if (meta.name !== name) errors.push(`${path}: name ${JSON.stringify(meta.name)} does not match the file name`);
    else if (!plainName(meta.webp) || !plainName(meta.jpg)) {
      const field = plainName(meta.webp) ? "jpg" : "webp";
      errors.push(`${path}: ${field} ${JSON.stringify((meta as Obj)[field])} must be a plain file name, not a path`);
    } else {
      const media = [`photos/${meta.webp}`, `photos/${meta.jpg}`].filter((p) => !allPaths.has(p));
      if (media.length)
        errors.push(`${path}: ${media.join(", ")} ${media.length === 1 ? "is" : "are"} not among the version's files`);
      else if (!lic.ok) errors.push(`${path}: ${lic.reason}`);
      else if (!meta.credit?.author?.trim() || !meta.credit.sourceUrl)
        errors.push(`${path}: credit needs author and sourceUrl`);
      else photos[name] = meta;
    }
  }
  return photos;
}

/** Shape-checks speech/part-N.json; every error names part N so the creator knows which upload is broken. */
function speechFile(n: number, x: unknown, allPaths: ReadonlySet<string>): { file: SpeechFile } | { errors: string[] } {
  const at = `part ${n}: speech/part-${n}.json`;
  if (!isObj(x)) return { errors: [`${at} must be an object`] };
  const errors: string[] = [];
  const { textSha256: sha, mime, durationSec, words, audio } = x;
  if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha))
    errors.push(`${at}.textSha256 must be 64 lowercase hex characters`);
  if (mime !== "audio/mpeg" && mime !== "audio/wav") errors.push(`${at}.mime must be audio/mpeg or audio/wav`);
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0)
    errors.push(`${at}.durationSec must be a finite number over 0`);
  if (!Array.isArray(words)) {
    errors.push(`${at}.words must be an array of { word, start, end, charStart, charEnd }`);
  } else {
    words.forEach((w, i) => {
      const bad =
        !isObj(w) ||
        typeof w.word !== "string" ||
        ["start", "end", "charStart", "charEnd"].some(
          (k) => typeof w[k] !== "number" || !Number.isFinite(w[k] as number),
        );
      if (bad) errors.push(`${at}.words[${i}] must be a string word with finite start, end, charStart and charEnd`);
    });
  }
  const expected =
    mime === "audio/mpeg" ? `audio/part-${n}.mp3` : mime === "audio/wav" ? `audio/part-${n}.wav` : undefined;
  if (typeof audio !== "string") errors.push(`${at}.audio must be the audio file's path inside the version`);
  else if (expected !== undefined && audio !== expected)
    errors.push(`${at}.audio must be ${expected} for mime ${mime}`);
  else if (!allPaths.has(audio)) errors.push(`${at}.audio ${JSON.stringify(audio)} is not among the version's files`);
  if (errors.length) return { errors };
  return {
    file: {
      textSha256: sha as string,
      mime: mime as string,
      durationSec: durationSec as number,
      words: words as TtsWord[],
      audio: audio as string,
    },
  };
}

const AUGIO_FIELDS = ["title", "language", "voice", "theme"] as const;

/**
 * Parses augio.json; unknown fields at either level are errors so a typo cannot silently change the voice.
 * `files` is the version's paths, forwarded to `validateTheme` so an avatar must be among them. Omit it only
 * when there is no theme (the field is then ignored).
 */
export function parseAugioConfig(
  x: unknown,
  files?: readonly string[],
): { ok: true; config: AugioConfig } | { ok: false; errors: string[] } {
  if (!isObj(x)) return { ok: false, errors: ["must be an object with title, language and voice"] };
  const errors: string[] = [];
  for (const k of Object.keys(x))
    if (!(AUGIO_FIELDS as readonly string[]).includes(k))
      errors.push(`unknown field ${JSON.stringify(k)} (allowed: ${AUGIO_FIELDS.join(", ")})`);
  if (typeof x.title !== "string" || x.title.length < 1 || x.title.length > 120)
    errors.push("title must be a string of 1 to 120 characters");
  if (!(LANGUAGES as readonly string[]).includes(x.language as string))
    errors.push(`language must be one of ${LANGUAGES.join(", ")}`);
  if (!isObj(x.voice)) {
    errors.push("voice must be an object with id, style and model");
  } else {
    for (const k of Object.keys(x.voice))
      if (!["id", "style", "model"].includes(k))
        errors.push(`voice: unknown field ${JSON.stringify(k)} (allowed: id, style, model)`);
    if (typeof x.voice.id !== "string" || !VOICE_ID.test(x.voice.id))
      errors.push(`voice.id ${JSON.stringify(x.voice.id)} must be 3-20 letters or voice_ plus 6-64 letters and digits`);
    if (typeof x.voice.style !== "string" || x.voice.style.length > 200)
      errors.push("voice.style must be a string of at most 200 characters");
    if (typeof x.voice.model !== "string" || !VOICE_MODELS.includes(x.voice.model as (typeof VOICE_MODELS)[number]))
      errors.push(`voice.model must be ${VOICE_MODELS.join(" or ")}`);
  }
  let theme: Theme | undefined;
  if (x.theme !== undefined) {
    const verdict = validateTheme(x.theme, files);
    if (!verdict.ok) errors.push(...verdict.errors);
    else theme = verdict.theme;
  }
  if (errors.length) return { ok: false, errors };
  const voice = x.voice as Obj;
  return {
    ok: true,
    config: {
      title: x.title as string,
      language: x.language as AugioConfig["language"],
      voice: { id: voice.id as string, style: voice.style as string, model: voice.model as string },
      ...(theme ? { theme } : {}),
    },
  };
}

/**
 * Validates and compiles an uploaded version into a feed with the EXISTING validatePart and compilePart, replaying
 * the creator's uploaded speech (speech/part-N.json, keyed by the narration's hash) instead of calling a paid TTS.
 * `files` holds the version's text files; `paths` every file in the version, media included (default: the keys of
 * `files`). Creator mistakes are collected as errors naming their part (1-based), never thrown.
 */
export async function compileVersion(i: CompileInput): Promise<CompileResult> {
  try {
    return await compileInner(i);
  } catch (e) {
    // Whatever a creator's files do, publish answers with a list of errors, never a 500.
    return { ok: false, errors: [`the version could not be compiled: ${(e as Error).message}`] };
  }
}

type CompileInput = {
  handle: string;
  slug: string;
  version: number;
  files: Map<string, Uint8Array>;
  paths?: ReadonlySet<string>;
};
type CompileResult =
  | {
      ok: true;
      feed: {
        version: number;
        parts: TimedPart[];
        photos: Record<string, PhotoSource>;
        clips?: Record<string, FollowupClip>;
      };
      config: AugioConfig;
    }
  | { ok: false; errors: string[] };

async function compileInner(i: CompileInput): Promise<CompileResult> {
  const allPaths = i.paths ?? new Set(i.files.keys());
  // augio.json gates the whole version, so its errors stand alone; the rest are collected below.
  const augio = readJson(i.files, "augio.json");
  if (!augio.ok) return { ok: false, errors: [augio.error] };
  const config = parseAugioConfig(augio.value, [...allPaths]);
  if (!config.ok) return { ok: false, errors: config.errors.map((e) => `augio.json: ${e}`) };

  const errors: string[] = [];
  const thread = readJson(i.files, "thread.json");
  let rawParts: unknown[] | undefined;
  if (!thread.ok) errors.push(thread.error);
  else if (!Array.isArray(thread.value)) errors.push("thread.json must be a JSON array of parts");
  else if (thread.value.length === 0) errors.push("thread.json needs at least 1 part");
  else rawParts = thread.value;

  const clips = loadClipFiles(i.files, allPaths, errors);
  const photos = loadPhotoFiles(i.files, allPaths, errors);

  const parts: (AuthoredPart | undefined)[] = [];
  rawParts?.forEach((raw) => {
    const n = parts.length + 1;
    let v: ReturnType<typeof validatePart>;
    try {
      v = validatePart(raw, { clips, photos });
    } catch (e) {
      v = { ok: false, errors: [`could not be read: ${(e as Error).message}`] };
    }
    if (v.ok && v.part.followup !== undefined)
      v = { ok: false, errors: ["followup is reserved for AI follow-ups; remove it from uploaded parts"] };
    if (v.ok) parts.push(v.part);
    else {
      errors.push(...v.errors.map((e) => `part ${n}: ${e}`));
      parts.push(undefined);
    }
  });

  const url = (p: string) => mediaUrl(i.handle, i.slug, i.version, p);
  // Like buildThread's copyClips/copyPhotos: only the clips the thread plays, but the WHOLE photo library,
  // because follow-ups may show any photo.
  const used = new Set(
    parts.flatMap((p) =>
      p ? p.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((x) => x.src) : []))) : [],
    ),
  );
  const sources: Record<string, ClipSource & { events?: ClipEvent[] }> = {};
  for (const name of used) {
    const m = clips[name];
    if (!m) continue; // validatePart already named the missing recording
    sources[name] = {
      width: m.width,
      height: m.height,
      duration: m.duration,
      mp4: url(`clips/${m.mp4}`),
      ...(m.webm ? { webm: url(`clips/${m.webm}`) } : {}),
      poster: url(`clips/${m.poster}`),
      ...(m.web ? { url: m.web.url, credit: webCredit(m.web) } : {}),
      ...(m.events ? { events: m.events } : {}),
    };
  }
  const photoSources: Record<string, PhotoSource> = {};
  for (const [name, m] of Object.entries(photos)) {
    photoSources[name] = {
      width: m.width,
      height: m.height,
      description: m.description,
      webp: url(`photos/${m.webp}`),
      jpg: url(`photos/${m.jpg}`),
      credit: m.credit,
    };
  }

  const speech = new Map<string, SpeechFile>();
  const speechOf: (SpeechFile | undefined)[] = [];
  for (const [idx, part] of parts.entries()) {
    if (!part) {
      speechOf.push(undefined); // the part's validation errors already say what is wrong with it
      continue;
    }
    const n = idx + 1;
    const raw = readJson(i.files, `speech/part-${n}.json`);
    if (!raw.ok) {
      errors.push(`part ${n}: ${raw.error}`);
      speechOf.push(undefined);
      continue;
    }
    const checked = speechFile(n, raw.value, allPaths);
    if ("errors" in checked) {
      errors.push(...checked.errors);
      speechOf.push(undefined);
      continue;
    }
    const file = checked.file;
    const sha = await textSha256(parseNarration(part.narration).spoken);
    if (sha !== file.textSha256) {
      errors.push(
        `part ${n}: speech/part-${n}.json was made for different text (its sha256 is ${file.textSha256}, the narration hashes to ${sha})`,
      );
      speechOf.push(undefined);
      continue;
    }
    speech.set(file.textSha256, file);
    speechOf.push(file);
  }

  const replay = new ReplayTts(speech);
  const timed: TimedPart[] = [];
  for (const [idx, part] of parts.entries()) {
    const file = speechOf[idx];
    if (!part || !file) continue;
    try {
      const { timed: t } = await compilePart(part, replay, idx + 1, url(file.audio), sources, photoSources);
      timed.push(t);
    } catch (e) {
      errors.push(`part ${idx + 1}: ${(e as Error).message}`);
    }
  }

  if (errors.length) return { ok: false, errors };
  // The recordings the creator opened to follow-ups (followups: "silent"), with what the agent needs to find a moment.
  const followupClips: Record<string, FollowupClip> = {};
  for (const [name, m] of Object.entries(clips)) {
    if (m.followups !== "silent") continue;
    followupClips[name] = {
      width: m.width,
      height: m.height,
      duration: m.duration,
      mp4: url(`clips/${m.mp4}`),
      ...(m.webm ? { webm: url(`clips/${m.webm}`) } : {}),
      poster: url(`clips/${m.poster}`),
      ...(m.web ? { url: m.web.url, credit: webCredit(m.web) } : {}),
      ...(m.events ? { events: m.events } : {}),
      kind: m.kind,
      ...(m.fontPx !== undefined ? { fontPx: m.fontPx } : {}),
      ...(m.description ? { description: m.description } : {}),
      ...(m.timeline ? { timeline: m.timeline } : {}),
    };
  }
  const feed = {
    version: i.version,
    parts: timed,
    photos: photoSources,
    ...(Object.keys(followupClips).length ? { clips: followupClips } : {}),
  };
  return { ok: true, feed, config: config.config };
}
