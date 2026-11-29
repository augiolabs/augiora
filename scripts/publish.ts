import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ClipLibrary } from "../src/scene/clip";
import { parseNarration } from "../src/scene/narration";
import type { PhotoLibrary } from "../src/scene/photo";
import type { AuthoredPart } from "../src/scene/types";
import { validatePart } from "../src/scene/validate";
import { validateTheme } from "../src/theme/validate";
import { KNOWLEDGE_PATH, secretName, validateKnowledge, type KnowledgeBundle } from "../src/knowledge/validate";
import type { TtsProvider } from "../src/tts/types";
import { contentTypeFor, parseManifest, type VersionFile } from "../worker/augio";
import { textSha256 } from "../worker/replay-tts";
import { arg, charsToSpend, readVar, selectVoice } from "./build-thread";
import { loadClips } from "./clip";
import { loadPhotos } from "./photo";
import { DEFAULT_SLUG, contentBase, contentPaths } from "./thread-check";

const EXT: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav" };
const enc = (s: string) => new TextEncoder().encode(s);
const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** `augio.json`'s theme when the file has one. Undefined when it has none, or is not JSON (the Worker reports a bad file). */
function themeOf(text: string): { theme: unknown } | undefined {
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v) && "theme" in v) return { theme: v.theme };
  } catch {
    // invalid JSON is the Worker's error, at upload
  }
  return undefined;
}

/** File names directly inside content/<slug>/assets, as version paths. Subfolders are not avatars. */
function assetPaths(dir: string): string[] {
  const assets = join(dir, "assets");
  if (!existsSync(assets)) return [];
  return readdirSync(assets, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => `assets/${e.name}`);
}

/** Validates thread.json the way `npm run thread` does, so a broken part reads the same before any upload. */
function readParts(threadPath: string, clips: ClipLibrary, photos: PhotoLibrary): AuthoredPart[] {
  const authored = JSON.parse(readFileSync(threadPath, "utf8")) as unknown[];
  return authored.map((raw, i) => {
    const v = validatePart(raw, { clips, photos });
    if (!v.ok) throw new Error(`part ${i + 1} is invalid:\n${v.errors.join("\n")}`);
    return v.part;
  });
}

/** Folders a copied repository brings along that never belong in knowledge. */
const SKIPPED_DIRS = new Set([".git", "node_modules"]);

/**
 * `<dir>/knowledge/**` as one bundle, checked with the Worker's own validator. Only text goes in: a file that is not
 * UTF-8 or holds a NUL byte is skipped, and so is a file whose name usually holds secrets (`.env`, keys), so it never
 * leaves the machine; each skipped file is named with its reason. A token inside a file stops the publish instead,
 * since only the creator can tell what to cut. Symlinks are not followed. Null when there is no knowledge folder.
 */
export function packKnowledge(dir: string): { bundle: KnowledgeBundle | null; skipped: string[] } {
  const base = join(dir, "knowledge");
  if (!existsSync(base)) return { bundle: null, skipped: [] };
  const files: KnowledgeBundle["files"] = [];
  const skipped: string[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const walk = (rel: string) => {
    for (const e of readdirSync(join(base, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name)) walk(path);
      } else if (e.isFile()) {
        const secret = secretName(path);
        if (secret) {
          skipped.push(`${path} (${secret})`);
          continue;
        }
        let text: string;
        try {
          text = decoder.decode(readFileSync(join(base, path)));
        } catch {
          skipped.push(`${path} (not text)`);
          continue;
        }
        if (text.includes("\u0000")) skipped.push(`${path} (not text)`);
        else files.push({ path, text });
      }
    }
  };
  walk("");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  skipped.sort();
  const bundle: KnowledgeBundle = { format: 1, files };
  const verdict = validateKnowledge(bundle);
  if (!verdict.ok) throw new Error(verdict.errors.map((e) => `knowledge/: ${e}`).join("\n"));
  return { bundle: files.length ? bundle : null, skipped };
}

/** Characters of spoken narration across all parts: what a publish would voice with the free fake voice. */
function narrationChars(threadPath: string): number {
  const parts = JSON.parse(readFileSync(threadPath, "utf8")) as { narration: string }[];
  return parts.reduce((n, p) => n + parseNarration(p.narration).spoken.length, 0);
}

/**
 * The files of an uploadable version from content/<slug>/: augio.json and thread.json as they are, one speech JSON
 * and its audio per part (synthesized with `tts`), the media of the clips the thread plays, the media of the WHOLE
 * photo library (follow-ups may show any photo), every *.md as curated/<name>.md and any files in assets/, plus the
 * manifest that tells the platform what to expect. A theme in augio.json is checked with validateTheme before any
 * voice call. Throws before any upload when the content is broken or the manifest is refused.
 */
export async function assembleVersion(o: {
  root: string;
  slug: string;
  tts: TtsProvider;
  contentDir?: string;
}): Promise<{ files: Map<string, Uint8Array>; manifest: { files: VersionFile[] }; skipped: string[] }> {
  const { dir, thread } = contentPaths(o.root, o.slug, o.contentDir);
  const augioPath = join(dir, "augio.json");
  if (!existsSync(augioPath)) throw new Error(`no augio.json at ${augioPath}`);
  const augioText = readFileSync(augioPath, "utf8");
  // Before any voice call: the same validateTheme the Worker runs at publish. An avatar is assets/<name>,
  // so the planned paths are enough; speech files cannot change the verdict.
  const assets = assetPaths(dir);
  const theme = themeOf(augioText);
  if (theme) {
    const verdict = validateTheme(theme.theme, ["augio.json", "thread.json", ...assets]);
    if (!verdict.ok) throw new Error(verdict.errors.map((e) => `augio.json: ${e}`).join("\n"));
  }
  const lib = loadClips(join(dir, "clips"));
  const pics = loadPhotos(join(dir, "photos"));
  if (lib.errors.length || pics.errors.length) throw new Error([...lib.errors, ...pics.errors].join("\n"));
  const parts = readParts(thread, lib.clips, pics.photos);
  // Before any voice call, like the theme: a secret or an oversized knowledge folder stops here.
  const knowledge = packKnowledge(dir);
  const files = new Map<string, Uint8Array>();
  files.set("augio.json", enc(augioText));
  for (const rel of assets) files.set(rel, new Uint8Array(readFileSync(join(dir, rel))));
  files.set("thread.json", enc(readFileSync(thread, "utf8")));
  for (const [i, part] of parts.entries()) {
    const n = i + 1;
    const spoken = parseNarration(part.narration).spoken;
    const r = await o.tts.synthesize(spoken);
    const ext = EXT[r.mime];
    if (!ext) throw new Error(`part ${n}: unsupported audio type ${r.mime}`);
    files.set(
      `speech/part-${n}.json`,
      enc(
        JSON.stringify({
          textSha256: await textSha256(spoken),
          mime: r.mime,
          durationSec: r.durationSec,
          words: r.words,
          audio: `audio/part-${n}.${ext}`,
        }),
      ),
    );
    files.set(`audio/part-${n}.${ext}`, r.audio);
  }
  // Like buildThread's copyClips/copyPhotos: the clips the thread plays and those opened to follow-ups, and the whole
  // photo library.
  const used = new Set([
    ...parts.flatMap((p) =>
      p.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((x) => x.src) : []))),
    ),
    ...Object.entries(lib.clips).flatMap(([name, m]) => (m.followups === "silent" ? [name] : [])),
  ]);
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
  if (knowledge.bundle) files.set(KNOWLEDGE_PATH, enc(JSON.stringify(knowledge.bundle)));
  const manifest: { files: VersionFile[] } = { files: [] };
  for (const [path, bytes] of files) {
    const contentType = contentTypeFor(path);
    if (contentType === null) throw new Error(`${path}: no allow-listed content type`);
    manifest.files.push({ path, size: bytes.length, sha256: sha256Hex(bytes), contentType });
  }
  const checked = parseManifest(manifest);
  if (!checked.ok) throw new Error(checked.error); // an unsafe name or a file over the limits stops before any upload
  return { files, manifest, skipped: knowledge.skipped };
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
 * The token is never printed.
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
  const selected = await selectVoice(root, argv, {
    voice: augio.voice?.id,
    model: augio.voice?.model,
    style: augio.voice?.style,
    language: augio.language,
  });
  if (!selected) return; // selectVoice already said what is missing
  if (argv.includes("--dry")) {
    const chars = selected.cache ? charsToSpend(paths.thread, selected.cache) : narrationChars(paths.thread);
    console.log(
      `content/${slug}: a publish would voice ${chars} characters with the ${selected.label} voice${selected.cache ? " (cached parts cost nothing)" : ""}`,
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
  const { files, manifest, skipped } = await assembleVersion({ root, slug, tts: selected.tts, contentDir });
  if (skipped.length) console.log(`knowledge/: left out ${skipped.length} file(s): ${skipped.join(", ")}`);
  const parts = manifest.files.filter((f) => /^speech\/part-\d+\.json$/.test(f.path)).length;
  console.log(
    `content/${slug}: voiced ${parts} parts into ${manifest.files.length} files with the ${selected.label} voice`,
  );
  const version = await nextVersion(api, token, slug, fetchFn);
  console.log(`content/${slug}: uploading ${manifest.files.length} files as version ${version}`);
  const { link } = await uploadVersion({ api, token, slug, version, files, manifest, fetchFn });
  console.log(`published ${new URL(link, api).href}`);
}
