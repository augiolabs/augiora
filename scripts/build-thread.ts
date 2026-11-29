import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { compilePart } from "../src/scene/compile";
import { parseNarration } from "../src/scene/narration";
import { validatePart } from "../src/scene/validate";
import { validateTheme, type Theme } from "../src/theme/validate";
import { LocalWhisperAligner, RestAligner } from "../src/tts/align";
import { AlignedTts } from "../src/tts/aligned";
import { ElevenLabsTts } from "../src/tts/elevenlabs";
import { FakeTts } from "../src/tts/fake";
import { DEFAULT_GEMINI_VOICE, DEFAULT_VOICE_STYLE, GEMINI_TTS_MODEL, GeminiTts } from "../src/tts/gemini";
import type { TtsProvider, TtsResult } from "../src/tts/types";
import { webCredit, type ClipEvent, type ClipLibrary } from "../src/scene/clip";
import type { AuthoredPart, ClipSource, PhotoSource, TimedPart } from "../src/scene/types";
import { loadClips } from "./clip";
import { Mp3Tts } from "./mp3-tts";
import { PlatformTts } from "./platform-tts";
import { copyPhotos, loadPhotos } from "./photo";
import type { PhotoLibrary } from "../src/scene/photo";
import { DEFAULT_SLUG, contentPaths } from "./thread-check";

export type BuildOptions = {
  threadPath: string;
  outDir: string;
  tts: TtsProvider;
  /** Recordings folder; default `clips/` next to thread.json. */
  clipsDir?: string;
  /** Photo library folder; default `photos/` next to thread.json. */
  photosDir?: string;
  /** URL path under which `outDir` is served; default /feed. */
  urlBase?: string;
};

/** Characters a paid voice may spend in one run without --force. */
export const CHAR_GUARD = 5000;

const EXT: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav" };

function readParts(
  threadPath: string,
  clips: ClipLibrary = loadClips(join(dirname(threadPath), "clips")).clips,
  photos: PhotoLibrary = loadPhotos(join(dirname(threadPath), "photos")).photos,
): AuthoredPart[] {
  const authored = JSON.parse(readFileSync(threadPath, "utf8")) as unknown[];
  return authored.map((raw, i) => {
    const v = validatePart(raw, { clips, photos });
    if (!v.ok) throw new Error(`part ${i + 1} is invalid:\n${v.errors.join("\n")}`);
    return v.part;
  });
}

/** The creator's look from augio.json next to the thread, checked as publish checks it; none when there is none. */
function themeOf(threadPath: string): Theme | undefined {
  const path = join(dirname(threadPath), "augio.json");
  if (!existsSync(path)) return undefined;
  const theme = (JSON.parse(readFileSync(path, "utf8")) as { theme?: unknown }).theme;
  if (theme === undefined) return undefined;
  const v = validateTheme(theme);
  if (!v.ok) throw new Error(v.errors.map((e) => `augio.json: ${e}`).join("\n"));
  return v.theme;
}

/** Validates and compiles every authored part, then writes feed.json (with the creator's theme) and one audio file per part. */
export async function buildThread({
  threadPath,
  outDir,
  tts,
  clipsDir,
  photosDir,
  urlBase = "/feed",
}: BuildOptions): Promise<{
  parts: TimedPart[];
  version: number;
  photos?: Record<string, PhotoSource>;
  theme?: Theme;
}> {
  const theme = themeOf(threadPath);
  const dir = clipsDir ?? join(dirname(threadPath), "clips");
  const lib = loadClips(dir);
  const picDir = photosDir ?? join(dirname(threadPath), "photos");
  const pics = loadPhotos(picDir);
  if (lib.errors.length || pics.errors.length) throw new Error([...lib.errors, ...pics.errors].join("\n"));
  const authored = readParts(threadPath, lib.clips, pics.photos);
  mkdirSync(outDir, { recursive: true });
  const sources = copyClips(authored, lib.clips, dir, join(outDir, "clips"), `${urlBase}/clips`);
  // The whole library goes into the feed: follow-ups may show any of its photos, not only the ones the thread uses.
  const photos = copyPhotos(pics.photos, picDir, join(outDir, "photos"), `${urlBase}/photos`);
  const parts: TimedPart[] = [];
  for (const [i, part] of authored.entries()) {
    const n = i + 1;
    const { timed, audio, mime } = await compilePart(part, tts, n, "", sources, photos);
    const ext = EXT[mime];
    if (!ext) throw new Error(`part ${n}: unsupported audio type ${mime}`);
    const file = `part-${n}.${ext}`;
    for (const other of Object.values(EXT))
      if (other !== ext) rmSync(join(outDir, `part-${n}.${other}`), { force: true });
    writeFileSync(join(outDir, file), audio);
    timed.audioUrl = `${urlBase}/${file}`;
    parts.push(timed);
  }
  const feedPath = join(outDir, "feed.json");
  let version = 1;
  if (existsSync(feedPath)) {
    const prev = JSON.parse(readFileSync(feedPath, "utf8")) as {
      parts: unknown;
      version: number;
      photos?: unknown;
      theme?: unknown;
    };
    const same =
      JSON.stringify(prev.parts) === JSON.stringify(parts) &&
      JSON.stringify(prev.photos ?? {}) === JSON.stringify(photos) &&
      JSON.stringify(prev.theme ?? null) === JSON.stringify(theme ?? null);
    version = same ? prev.version : prev.version + 1;
  }
  const feed = {
    parts,
    version,
    ...(Object.keys(photos).length ? { photos } : {}),
    ...(theme ? { theme } : {}),
  };
  writeFileSync(feedPath, JSON.stringify(feed, null, 2) + "\n");
  return feed;
}

/** Copies the recordings the parts use into the feed (R2 comes with deploy) and returns their player-facing sources. */
function copyClips(
  parts: AuthoredPart[],
  clips: ClipLibrary,
  from: string,
  to: string,
  url: string,
): Record<string, ClipSource & { events?: ClipEvent[] }> {
  const used = new Set(
    parts.flatMap((p) =>
      p.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((x) => x.src) : []))),
    ),
  );
  const out: Record<string, ClipSource & { events?: ClipEvent[] }> = {};
  for (const name of used) {
    const m = clips[name]!;
    mkdirSync(to, { recursive: true });
    for (const f of [m.mp4, m.webm, m.poster]) if (f) copyFileSync(join(from, f), join(to, f));
    out[name] = {
      width: m.width,
      height: m.height,
      duration: m.duration,
      mp4: `${url}/${m.mp4}`,
      ...(m.webm ? { webm: `${url}/${m.webm}` } : {}),
      poster: `${url}/${m.poster}`,
      ...(m.web ? { url: m.web.url, credit: webCredit(m.web) } : {}),
      ...(m.events ? { events: m.events } : {}),
    };
  }
  return out;
}

/**
 * Keeps each synthesized text on disk, keyed by a hash of the provider identity (voice, model, settings) and text, so an unchanged part costs nothing.
 * `spent` counts the characters sent to the inner provider.
 */
export class CachedTts implements TtsProvider {
  spent = 0;
  constructor(
    private readonly inner: TtsProvider,
    private readonly dir: string,
    private readonly identity: string,
  ) {}

  private paths(text: string): { meta: string; bin: string } {
    const k = createHash("sha256")
      .update(JSON.stringify([this.identity, text]))
      .digest("hex");
    return { meta: join(this.dir, `${k}.json`), bin: join(this.dir, `${k}.bin`) };
  }

  has(text: string): boolean {
    const { meta, bin } = this.paths(text);
    return existsSync(meta) && existsSync(bin);
  }

  async synthesize(text: string): Promise<TtsResult> {
    const { meta, bin } = this.paths(text);
    if (this.has(text)) {
      const m = JSON.parse(readFileSync(meta, "utf8")) as Omit<TtsResult, "audio">;
      return { ...m, audio: new Uint8Array(readFileSync(bin)) };
    }
    const r = await this.inner.synthesize(text);
    this.spent += text.length;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(bin, r.audio);
    writeFileSync(meta, JSON.stringify({ mime: r.mime, durationSec: r.durationSec, words: r.words }));
    return r;
  }
}

/** Characters the cache does not hold yet, i.e. what a build would spend. */
export function charsToSpend(threadPath: string, cache: CachedTts): number {
  return readParts(threadPath)
    .map((p) => parseNarration(p.narration).spoken)
    .filter((t) => !cache.has(t))
    .reduce((n, t) => n + t.length, 0);
}

/** A setting from the environment, else from the first of `files` that sets it (read only by the CLI scripts, never logged). */
export function readVar(root: string, name: string, files: string[] = [".dev.vars"]): string | undefined {
  if (process.env[name]) return process.env[name];
  for (const file of files) {
    const f = join(root, file);
    if (!existsSync(f)) continue;
    const line = readFileSync(f, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${name}=`));
    const v = line
      ?.slice(name.length + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (v) return v;
  }
  return undefined;
}

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** What a creator's augio.json may decide about the Gemini voice; each field wins over the environment default. */
export type VoiceOverride = { voice?: string; model?: string; style?: string; language?: string };

/** The voice `selectVoice` settled on: the provider to synthesize with, the paid-voice cache when there is one, and its label. */
export type SelectedVoice = { tts: TtsProvider; cache?: CachedTts; label: string };

/**
 * The voice block of `main`, shared with `npm run publish`: `--voice fake|gemini|elevenlabs` (default fake, or
 * AGU_VOICE), `--lang` and `--aligner` for Gemini; `over` (a creator's augio.json) wins over the environment defaults
 * for Gemini's voice id, model, style and language. A paid voice is cached in .cache/tts under the identity it always
 * had, and Gemini's WAV is wrapped in Mp3Tts so the feed gets MP3. On a configuration error prints the message, sets
 * process.exitCode = 2 and returns null.
 */
export async function selectVoice(
  root: string,
  argv: string[],
  over: VoiceOverride = {},
): Promise<SelectedVoice | null> {
  const voice = arg(argv, "--voice") ?? process.env.AGU_VOICE ?? "fake";
  if (voice === "fake") return { tts: new FakeTts(), label: "fake" }; // the scripted fake voice: nothing to set up
  if (voice === "elevenlabs") {
    const apiKey = readVar(root, "ELEVENLABS_API_KEY");
    const voiceId = readVar(root, "ELEVENLABS_VOICE_ID");
    if (!apiKey || !voiceId) {
      console.error("ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID must be set (env or .dev.vars)");
      process.exitCode = 2;
      return null;
    }
    const el = new ElevenLabsTts({ apiKey, voiceId });
    return { tts: new CachedTts(el, join(root, ".cache/tts"), el.identity), label: "ElevenLabs" };
  }
  if (voice === "platform") {
    // The platform voices the script (POST /api/creator/speak): the creator's token and API, never a voice key.
    const token = readVar(root, "AUGIO_TOKEN", [".env.augio"]);
    const api = arg(argv, "--api") ?? readVar(root, "AUGIO_API", [".env.augio"]);
    if (!token || !api) {
      console.error("AUGIO_TOKEN and AUGIO_API must be set (env or .env.augio) for --voice platform");
      process.exitCode = 2;
      return null;
    }
    const language = arg(argv, "--lang") ?? over.language ?? (process.env.AGU_LANGUAGE || "en");
    const pv = new PlatformTts({
      api,
      token,
      language,
      voice: {
        id: over.voice ?? DEFAULT_GEMINI_VOICE,
        style: over.style ?? DEFAULT_VOICE_STYLE,
        model: over.model ?? GEMINI_TTS_MODEL,
      },
    });
    const cache = new CachedTts(pv, join(root, ".cache/tts"), pv.identity);
    return { tts: cache, label: `platform (${pv.identity.split("|")[1]})`, cache };
  }
  if (voice !== "gemini") {
    console.error(`unknown voice ${JSON.stringify(voice)}; use fake, gemini, elevenlabs or platform`);
    process.exitCode = 2;
    return null;
  }
  const apiKey = readVar(root, "GEMINI_API_KEY");
  if (!apiKey) {
    console.error("GEMINI_API_KEY must be set (env or .dev.vars)");
    process.exitCode = 2;
    return null;
  }
  const language = arg(argv, "--lang") ?? over.language ?? (process.env.AGU_LANGUAGE || "en");
  if (!/^[a-z]{2,3}$/.test(language)) {
    console.error(`--lang must be a BCP-47 primary tag such as en, hu or es, not ${JSON.stringify(language)}`);
    process.exitCode = 2;
    return null;
  }
  const which = arg(argv, "--aligner") ?? "cloudflare";
  let aligner;
  if (which === "cloudflare") {
    const cf = [".env.cloudflare"];
    const accountId = readVar(root, "CF_ACCOUNT_ID", cf);
    const token = readVar(root, "CF_AI_TOKEN", cf);
    if (!accountId || !token) {
      console.error("CF_ACCOUNT_ID and CF_AI_TOKEN must be set (env or .env.cloudflare), or use --aligner local");
      process.exitCode = 2;
      return null;
    }
    aligner = new RestAligner({ accountId, token });
  } else if (which === "local") {
    aligner = new LocalWhisperAligner(process.env.LOCAL_WHISPER_URL ?? "http://127.0.0.1:8792/words");
  } else {
    console.error(`unknown aligner ${JSON.stringify(which)}; use cloudflare or local`);
    process.exitCode = 2;
    return null;
  }
  const aligned = new AlignedTts(
    new GeminiTts({
      apiKey,
      voice: over.voice ?? readVar(root, "GEMINI_VOICE") ?? DEFAULT_GEMINI_VOICE,
      model: over.model ?? readVar(root, "GEMINI_TTS_MODEL") ?? GEMINI_TTS_MODEL,
      style: over.style ?? process.env.AGU_VOICE_STYLE ?? DEFAULT_VOICE_STYLE,
    }),
    aligner,
    language,
  );
  const cache = new CachedTts(aligned, join(root, ".cache/tts"), aligned.identity);
  return { tts: new Mp3Tts(cache), cache, label: "Gemini" }; // WAV is cached, the feed gets MP3
}

/**
 * `npm run thread -- [--slug <slug>] [--voice fake|gemini|elevenlabs] [--lang <tag>] [--aligner cloudflare|local] [--dry] [--out <dir>]`:
 * builds content/<slug>/thread.json (default stand-in) into public/feed (or `--out <dir>`, served as /feed by a second dev instance)
 * with the fake voice, Gemini TTS (or AGU_VOICE=gemini) or ElevenLabs. Gemini returns no word times, so the audio is timed by Whisper:
 * `--aligner cloudflare` (default) calls Workers AI with CF_ACCOUNT_ID and CF_AI_TOKEN from the environment or .env.cloudflare, and
 * `--aligner local` calls `npm run whisper:local` (LOCAL_WHISPER_URL, default http://127.0.0.1:8792/words). `--lang` (or AGU_LANGUAGE,
 * default en) is the narration language. Voice: GEMINI_VOICE (default Sulafat), GEMINI_TTS_MODEL, AGU_VOICE_STYLE.
 * `--dry` with a paid voice only prints the characters a build would spend.
 */
export async function main(root: string, argv = process.argv.slice(2)) {
  const slug = arg(argv, "--slug") ?? (process.env.AGU_SLUG || DEFAULT_SLUG);
  let threadPath: string;
  try {
    threadPath = contentPaths(root, slug).thread;
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
    return;
  }
  if (!existsSync(threadPath)) {
    console.error(`no thread at content/${slug}/thread.json`);
    process.exitCode = 2;
    return;
  }
  const voice = arg(argv, "--voice") ?? process.env.AGU_VOICE ?? "fake";
  const selected = await selectVoice(root, argv);
  if (!selected) return; // selectVoice already said what is missing
  const { tts, cache, label } = selected;
  if (cache) {
    const toSpend = charsToSpend(threadPath, cache);
    if (argv.includes("--dry")) {
      console.log(`content/${slug}: a build would spend ${toSpend} ${label} characters (cached parts cost nothing)`);
      return;
    }
    if (toSpend > CHAR_GUARD && !argv.includes("--force")) {
      console.error(`refusing to spend ${toSpend} ${label} characters (over ${CHAR_GUARD}); pass --force to go ahead`);
      process.exitCode = 2;
      return;
    }
  }
  const outDir = resolve(root, arg(argv, "--out") ?? "public/feed");
  const feed = await buildThread({ threadPath, outDir, tts });
  console.log(
    `wrote ${relative(root, join(outDir, "feed.json"))} from content/${slug}: ${feed.parts.length} parts, version ${feed.version}, voice ${voice}`,
  );
  if (cache) console.log(`${label} characters spent this run: ${cache.spent}`);
}
