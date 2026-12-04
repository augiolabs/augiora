/** Words a creator handle may not use: reserved for platform paths and routing. */
export const RESERVED_HANDLES: readonly string[] = [
  "api",
  "m",
  "assets",
  "feed",
  "admin",
  "a",
  "static",
  "creator",
  "session",
  "fuszti-admin",
  "www",
  "app",
  "login",
  "health",
  "fonts",
  "public",
];

/** Upload shape, size and count caps. */
export const LIMITS = { fileBytes: 52_428_800, versionBytes: 314_572_800, files: 400 } as const;

export type VersionFile = { path: string; size: number; sha256: string; contentType: string };

const HANDLE_RE = /^[a-z0-9-]{2,40}$/;

/** A handle or slug has the allowed shape: 2-40 lowercase letters, digits and hyphens, no leading or trailing hyphen. */
function validShape(s: string): boolean {
  if (!HANDLE_RE.test(s)) return false;
  if (s.startsWith("-") || s.endsWith("-")) return false;
  return true;
}

/** A creator handle is a valid shape that is not a reserved word. */
export function validHandle(s: string): boolean {
  return validShape(s) && !RESERVED_HANDLES.includes(s);
}

/** An augio slug only needs the shape; reserved words are only reserved for handles. */
export function validSlug(s: string): boolean {
  return validShape(s);
}

const SAFE_PATH_RE = /^[a-z0-9._/-]+$/;

/** The only file types a version may hold, by lowercase extension. */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".md": "text/markdown",
  ".json": "application/json",
};

/** Content type for a path's lowercase extension, or null when unknown. */
export function contentTypeFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = name.slice(dot).toLowerCase();
  return Object.hasOwn(CONTENT_TYPES, ext) ? CONTENT_TYPES[ext]! : null;
}

/** Returns the path when it is safe to store and its type is allow-listed, else null. */
export function safeFilePath(p: string): string | null {
  if (p.length === 0 || p.length > 200) return null;
  if (!SAFE_PATH_RE.test(p)) return null;
  for (const segment of p.split("/")) {
    if (segment === "" || segment === "." || segment === ".." || segment.startsWith(".")) return null;
  }
  if (contentTypeFor(p) === null) return null;
  return p;
}

/** True only for media under a served prefix with an allow-listed media content type. */
export function isServed(path: string): boolean {
  const servedPrefix =
    path.startsWith("audio/") || path.startsWith("clips/") || path.startsWith("photos/") || path.startsWith("assets/");
  if (!servedPrefix) return false;
  const ct = contentTypeFor(path);
  return ct !== null && (ct.startsWith("audio/") || ct.startsWith("video/") || ct.startsWith("image/"));
}

/** R2 prefix for a version's files, ending with a slash. */
export function versionPrefix(creatorId: string, slug: string, version: number): string {
  return `augios/${creatorId}/${slug}/${version}/`;
}

/** Public media URL for a file inside a version. */
export function mediaUrl(handle: string, slug: string, version: number, path: string): string {
  return `/m/${handle}/${slug}/${version}/${path}`;
}

const ENTRY_KEYS = ["path", "size", "sha256", "contentType"];
const SHA_RE = /^[0-9a-f]{64}$/;

/** Validates a publish manifest: `{ files: VersionFile[] }`. */
export function parseManifest(x: unknown): { ok: true; files: VersionFile[] } | { ok: false; error: string } {
  if (typeof x !== "object" || x === null || Array.isArray(x))
    return { ok: false, error: "manifest must be an object" };
  const files = (x as Record<string, unknown>).files;
  if (!Array.isArray(files)) return { ok: false, error: "manifest.files must be an array" };
  if (files.length > LIMITS.files) return { ok: false, error: `too many files (${files.length} > ${LIMITS.files})` };

  const seen = new Set<string>();
  const out: VersionFile[] = [];
  let total = 0;
  let hasAugio = false;
  let hasThread = false;

  for (const entry of files) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return { ok: false, error: "each file must be an object" };
    }
    const rec = entry as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (!ENTRY_KEYS.includes(key)) return { ok: false, error: `unknown key "${key}"` };
    }

    const { path, size, sha256, contentType } = rec;
    if (typeof path !== "string" || safeFilePath(path) === null)
      return { ok: false, error: `unsafe path ${JSON.stringify(path)}` };
    if (seen.has(path)) return { ok: false, error: `duplicate path "${path}"` };
    seen.add(path);

    if (typeof size !== "number" || !Number.isInteger(size) || size < 0 || size > LIMITS.fileBytes) {
      return { ok: false, error: `size must be an integer in [0, ${LIMITS.fileBytes}] (path "${path}")` };
    }
    total += size;
    if (total > LIMITS.versionBytes)
      return { ok: false, error: `version too large (over ${LIMITS.versionBytes} bytes)` };

    if (typeof sha256 !== "string" || !SHA_RE.test(sha256)) {
      return { ok: false, error: `sha256 must be 64 lowercase hex characters (path "${path}")` };
    }

    const expected = contentTypeFor(path);
    if (typeof contentType !== "string" || contentType !== expected) {
      return { ok: false, error: `contentType must be ${JSON.stringify(expected)} (path "${path}")` };
    }

    if (path === "augio.json") hasAugio = true;
    if (path === "thread.json") hasThread = true;

    out.push({ path, size, sha256, contentType });
  }

  if (!hasAugio) return { ok: false, error: "manifest must include augio.json" };
  if (!hasThread) return { ok: false, error: "manifest must include thread.json" };

  return { ok: true, files: out };
}
