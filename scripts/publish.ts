import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ClipLibrary } from "../src/scene/clip";
import { parseNarration } from "../src/scene/narration";
import type { PhotoLibrary } from "../src/scene/photo";
import type { AuthoredPart } from "../src/scene/types";
import { validatePart } from "../src/scene/validate";
import { alignRecording } from "../src/tts/clip-speech";
import type { Aligner, TtsProvider } from "../src/tts/types";
import { FakeTts } from "../src/tts/fake";
import { contentTypeFor, parseManifest, type VersionFile } from "../worker/augio";
import { textSha256 } from "../worker/replay-tts";
import { alignerFor, arg, charsToSpend, readVar, selectVoice, speechPartCount, type CachedTts } from "./build-thread";
import { loadClips } from "./clip";
import { extractClipWav } from "./clip-speech";
import { encodeMp3 } from "./mp3-tts";
import { loadPhotos } from "./photo";
import { DEFAULT_SLUG, contentBase, contentPaths } from "./thread-check";

const EXT: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav" };
const enc = (s: string) => new TextEncoder().encode(s);
const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Validates thread.json the way `npm run thread` does, so a broken part reads the same before any upload. */
function readParts(threadPath: string, clips: ClipLibrary, photos: PhotoLibrary): AuthoredPart[] {
  const authored = JSON.parse(readFileSync(threadPath, "utf8")) as unknown[];
  return authored.map((raw, i) => {
    const v = validatePart(raw, { clips, photos });
    if (!v.ok) throw new Error(`part ${i + 1} is invalid:\n${v.errors.join("\n")}`);
    return v.part;
  });
}

/**
 * Aligns one talking-head part and returns the MP3 the player will play. Words and duration come from the recording,
 * not from a voice. The speech file still points at `audio/part-N.mp3`, which is what the Worker already accepts.
 */
async function alignClipPart(
  part: AuthoredPart,
  n: number,
  spoken: string,
  clips: ClipLibrary,
  clipsDir: string,
  aligner: Aligner | undefined,
  language: string,
) {
  const name = part.speech?.clip;
  if (!name) throw new Error(`part ${n}: missing speech clip`);
  if (!aligner) {
    throw new Error(`part ${n}: clip ${JSON.stringify(name)}'s audio needs an aligner; TTS is not used for this part`);
  }
  const meta = clips[name];
  if (!meta) throw new Error(`part ${n}: clip ${JSON.stringify(name)} is not in the library`);
  const wav = extractClipWav(join(clipsDir, meta.mp4));
  const aligned = await alignRecording(spoken, {
    aligner,
    audio: wav,
    mime: "audio/wav",
    language,
    durationSec: meta.duration,
  });
  return { ...aligned, audio: encodeMp3(aligned.audio), mime: "audio/mpeg" };
}

/** Characters of spoken narration a publish would voice. Clip-audio parts are aligned, not synthesized. */
function narrationChars(threadPath: string): number {
  const parts = JSON.parse(readFileSync(threadPath, "utf8")) as { narration?: string; speech?: unknown }[];
  return parts.reduce((n, p) => {
    if (p.speech !== undefined || typeof p.narration !== "string") return n;
    return n + parseNarration(p.narration).spoken.length;
  }, 0);
}

/**
 * The files of an uploadable version from content/<slug>/: augio.json and thread.json as they are, one speech JSON
 * and its audio per part (synthesized with `tts`), the media of the clips the thread plays, the media of the WHOLE
 * photo library (follow-ups may show any photo) and every *.md as curated/<name>.md, plus the manifest that tells the
 * platform what to expect. Throws before any upload when the content is broken or the manifest is refused.
 */
export async function assembleVersion(o: {
  root: string;
  slug: string;
  tts: TtsProvider;
  contentDir?: string;
  /** Required for a part whose speech is a clip's own audio. */
  aligner?: Aligner;
  /** BCP-47 primary tag for `aligner`. Default `en`. */
  language?: string;
}): Promise<{ files: Map<string, Uint8Array>; manifest: { files: VersionFile[] } }> {
  const { dir, thread } = contentPaths(o.root, o.slug, o.contentDir);
  const lib = loadClips(join(dir, "clips"));
  const pics = loadPhotos(join(dir, "photos"));
  if (lib.errors.length || pics.errors.length) throw new Error([...lib.errors, ...pics.errors].join("\n"));
  const parts = readParts(thread, lib.clips, pics.photos);
  const files = new Map<string, Uint8Array>();
  files.set("augio.json", enc(readFileSync(join(dir, "augio.json"), "utf8")));
  files.set("thread.json", enc(readFileSync(thread, "utf8")));
  const language = o.language ?? "en";
  for (const [i, part] of parts.entries()) {
    const n = i + 1;
    const spoken = parseNarration(part.narration).spoken;
    // A talking-head part is aligned here, the same way buildThread aligns it, and shipped as audio/part-N.mp3.
    // The Worker replays this file and never calls a voice. Other parts are synthesized as before.
    const voiced = part.speech
      ? await alignClipPart(part, n, spoken, lib.clips, join(dir, "clips"), o.aligner, language)
      : await o.tts.synthesize(spoken);
    const ext = EXT[voiced.mime];
    if (!ext) throw new Error(`part ${n}: unsupported audio type ${voiced.mime}`);
    files.set(
      `speech/part-${n}.json`,
      enc(
        JSON.stringify({
          textSha256: await textSha256(spoken),
          mime: voiced.mime,
          durationSec: voiced.durationSec,
          words: voiced.words,
          audio: `audio/part-${n}.${ext}`,
        }),
      ),
    );
    files.set(`audio/part-${n}.${ext}`, voiced.audio);
  }
  // Like buildThread's copyClips/copyPhotos: only the clips the thread plays, but the whole photo library.
  const used = new Set(
    parts.flatMap((p) =>
      p.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((x) => x.src) : []))),
    ),
  );
  for (const name of used) {
    const m = lib.clips[name]!;
    for (const f of [`${name}.json`, m.mp4, ...(m.webm ? [m.webm] : []), m.poster])
      files.set(`clips/${f}`, new Uint8Array(readFileSync(join(dir, "clips", f))));
  }
  for (const [name, m] of Object.entries(pics.photos)) {
    for (const f of [`${name}.json`, m.webp, m.jpg])
      files.set(`photos/${f}`, new Uint8Array(readFileSync(join(dir, "photos", f))));
  }
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")))
    files.set(`curated/${f}`, new Uint8Array(readFileSync(join(dir, f))));
  const manifest: { files: VersionFile[] } = { files: [] };
  for (const [path, bytes] of files) {
    const contentType = contentTypeFor(path);
    if (contentType === null) throw new Error(`${path}: no allow-listed content type`);
    manifest.files.push({ path, size: bytes.length, sha256: sha256Hex(bytes), contentType });
  }
  const checked = parseManifest(manifest);
  if (!checked.ok) throw new Error(checked.error); // an unsafe name or a file over the limits stops before any upload
  return { files, manifest };
}

/** Why a call failed, in the server's own words: its JSON `error` and `message`, or a 422's `errors` one per line. Never the token. */
async function explain(what: string, res: Response): Promise<string> {
  const text = await res.text();
  let body: Record<string, unknown> | undefined;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not the API's JSON (a proxy's error page, say): the raw text is quoted below
  }
  if (body && Array.isArray(body.errors) && body.errors.length) {
    return `${what}: HTTP ${res.status}:\n${body.errors.map((e) => String(e)).join("\n")}`;
  }
  const detail = body ? [body.error, body.message].filter((x) => typeof x === "string").join(": ") : text.trim();
  return `${what}: HTTP ${res.status}${detail ? ` ${detail}` : ""}`;
}

/** Uploads a version the way the creator API expects: one PUT per file, then one publish POST with the manifest. */
export async function uploadVersion(o: {
  api: string;
  token: string;
  slug: string;
  version: number;
  files: Map<string, Uint8Array>;
  manifest: { files: VersionFile[] };
  fetchFn?: typeof fetch;
}): Promise<{ link: string }> {
  const fetchFn = o.fetchFn ?? fetch;
  const base = `${o.api.replace(/\/+$/, "")}/api/creator/augios/${o.slug}/versions/${o.version}`;
  for (const [path, bytes] of o.files) {
    const res = await fetchFn(`${base}/files/${path}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${o.token}`,
        "x-content-sha256": sha256Hex(bytes),
        "content-length": String(bytes.length),
        "content-type": "application/octet-stream",
      },
      body: bytes as Uint8Array<ArrayBuffer>,
    });
    if (res.status !== 204) throw new Error(await explain(`upload of ${path}`, res));
  }
  const res = await fetchFn(`${base}/publish`, {
    method: "POST",
    headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest: o.manifest }),
  });
  if (res.status !== 200) throw new Error(await explain("publish", res));
  const body = (await res.json()) as { link: string; version: number };
  if (typeof body.link !== "string" || !body.link) throw new Error("publish: HTTP 200 without a link");
  return { link: body.link };
}

/** The version a publish should carry: the slug's listed version + 1, or 1 when the platform does not know the slug. */
export async function nextVersion(api: string, token: string, slug: string, fetchFn?: typeof fetch): Promise<number> {
  const res = await (fetchFn ?? fetch)(`${api.replace(/\/+$/, "")}/api/creator/augios`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status !== 200) throw new Error(await explain("listing augios", res));
  const rows = (await res.json()) as { slug: string; version: number | null }[];
  return (rows.find((r) => r.slug === slug)?.version ?? 0) + 1;
}

/** The voice and language fields of content/<slug>/augio.json that decide the synthesis. */
type AugioVoice = { language?: string; voice?: { id?: string; style?: string; model?: string } };

/**
 * `npm run publish -- --slug <slug> [--content-dir <dir>] [--api <url>] [--voice fake|gemini|elevenlabs] [--lang <tag>] [--aligner cloudflare|local] [--dry]`:
 * assembles content/<slug>/ (default stand-in) into the files of a version, voiced the way the folder's augio.json says,
 * uploads them one by one to the creator API and publishes. AUGIO_TOKEN and AUGIO_API come from the environment or
 * .env.augio in the repo root (--api wins). --dry only prints the characters a publish would voice and uploads nothing.
 * A part with `speech.clip` is aligned (`--aligner`) instead of voiced. A thread of only such parts does not call a
 * TTS voice. The token is never printed.
 */
export async function main(root: string, argv = process.argv.slice(2), fetchFn?: typeof fetch) {
  try {
    await run(root, argv, fetchFn);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
  }
}

async function run(root: string, argv: string[], fetchFn?: typeof fetch) {
  const slug = arg(argv, "--slug") ?? (process.env.AGU_SLUG || DEFAULT_SLUG);
  const dirArg = arg(argv, "--content-dir");
  const contentDir = dirArg ? resolve(process.env.INIT_CWD ?? process.cwd(), dirArg) : contentBase(root);
  const paths = contentPaths(root, slug, contentDir);
  if (!existsSync(paths.thread)) throw new Error(`no thread at ${paths.thread}`);
  const augioFile = join(paths.dir, "augio.json");
  if (!existsSync(augioFile))
    throw new Error(`no augio.json at ${augioFile}; publish takes the voice and language from it`);
  const augio = JSON.parse(readFileSync(augioFile, "utf8")) as AugioVoice;
  const clipAudio = speechPartCount(paths.thread);
  const partCount = (JSON.parse(readFileSync(paths.thread, "utf8")) as unknown[]).length;
  const onlyClipAudio = partCount > 0 && clipAudio === partCount;
  let tts: TtsProvider;
  let aligner: Aligner | undefined;
  let language: string;
  let label: string;
  let cache: CachedTts | undefined;
  if (onlyClipAudio) {
    const which = arg(argv, "--aligner");
    if (!which) {
      throw new Error(
        `content/${slug}: every part uses a clip's own audio; pass --aligner cloudflare or --aligner local. No voice is synthesized.`,
      );
    }
    const built = alignerFor(root, argv, which);
    if (!built) return;
    aligner = built;
    language = arg(argv, "--lang") ?? augio.language ?? "en";
    if (!/^[a-z]{2,3}$/.test(language)) {
      throw new Error(`--lang must be a BCP-47 primary tag such as en, hu or es, not ${JSON.stringify(language)}`);
    }
    tts = new FakeTts(); // never called: every part carries its own audio
    label = "clip audio";
  } else {
    const selected = await selectVoice(root, argv, {
      voice: augio.voice?.id,
      model: augio.voice?.model,
      style: augio.voice?.style,
      language: augio.language,
    });
    if (!selected) return; // selectVoice already said what is missing
    tts = selected.tts;
    aligner = selected.aligner;
    language = selected.language;
    label = selected.label;
    cache = selected.cache;
    if (clipAudio > 0 && !aligner) {
      throw new Error(
        `content/${slug}: a part uses a clip's own audio; pass --aligner cloudflare or --aligner local. TTS is not used for that part.`,
      );
    }
  }
  if (argv.includes("--dry")) {
    if (onlyClipAudio) {
      console.log(`content/${slug}: a publish would align ${clipAudio} clip-audio part(s) and voice 0 characters`);
      return;
    }
    const chars = cache ? charsToSpend(paths.thread, cache) : narrationChars(paths.thread);
    const extra = clipAudio ? `; ${clipAudio} part(s) use a clip's audio and are aligned, not voiced` : "";
    console.log(
      `content/${slug}: a publish would voice ${chars} characters with the ${label} voice${cache ? " (cached parts cost nothing)" : ""}${extra}`,
    );
    return;
  }
  const token = readVar(root, "AUGIO_TOKEN", [".env.augio"]);
  const api = arg(argv, "--api") ?? readVar(root, "AUGIO_API", [".env.augio"]);
  if (!token || !api) {
    const what = [!token && "AUGIO_TOKEN", !api && "AUGIO_API"].filter(Boolean).join(" and ");
    throw new Error(
      `${what} must be set (env or .env.augio in the repo root; the token is printed once by npm run admin -- creator add)`,
    );
  }
  const { files, manifest } = await assembleVersion({ root, slug, tts, contentDir, aligner, language });
  const parts = manifest.files.filter((f) => /^speech\/part-\d+\.json$/.test(f.path)).length;
  console.log(`content/${slug}: voiced ${parts} parts into ${manifest.files.length} files with the ${label} voice`);
  const version = await nextVersion(api, token, slug, fetchFn);
  console.log(`content/${slug}: uploading ${manifest.files.length} files as version ${version}`);
  const { link } = await uploadVersion({ api, token, slug, version, files, manifest, fetchFn });
  console.log(`published ${new URL(link, api).href}`);
}
