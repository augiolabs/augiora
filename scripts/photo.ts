import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { creditLine, licenseVerdict, stripHtml, type LicenseVerdict, type PhotoMeta } from "../src/scene/photo";
import type { PhotoCredit, PhotoSource } from "../src/scene/types";
import { ffmpegBin } from "./clip";
import { contentPaths } from "./thread-check";
import { plainNameError } from "./plain-name";

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Imported photos are at most this wide; 2000 px still holds a 2x Ken Burns zoom on a 960 px frame. */
export const MAX_WIDTH = 2000;
export const THUMB_WIDTH = 320;
/** Wikimedia asks API clients to identify themselves; set AGU_CONTACT to your site or email. */
export const USER_AGENT = `agu-photo/0.1 (${process.env.AGU_CONTACT ?? "set AGU_CONTACT to your site or email"})`;
/** A download larger than this is refused (Commons sized versions are far smaller). */
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const BITMAPS = ["image/jpeg", "image/png", "image/webp", "image/tiff"];

// ---- library ------------------------------------------------------------------------------------

/** Reads content/<slug>/photos/*.json; a photo whose files are missing or whose licence is not free is an error. */
export function loadPhotos(dir: string): { photos: Record<string, PhotoMeta>; errors: string[] } {
  const photos: Record<string, PhotoMeta> = {};
  const errors: string[] = [];
  if (!existsSync(dir)) return { photos, errors };
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const name = f.slice(0, -5);
    let meta: PhotoMeta;
    try {
      meta = JSON.parse(readFileSync(join(dir, f), "utf8")) as PhotoMeta;
    } catch (e) {
      errors.push(`photos/${f}: ${(e as Error).message}`);
      continue;
    }
    const lic = licenseVerdict(meta.credit?.license);
    const bad = plainNameError(meta, `photos/${f}`, ["webp", "jpg"]);
    const missing = [meta.webp, meta.jpg].filter((x) => !x || !existsSync(join(dir, x)));
    if (meta.name !== name) errors.push(`photos/${f}: name ${JSON.stringify(meta.name)} does not match the file name`);
    else if (bad) errors.push(bad);
    else if (missing.length)
      errors.push(`photos/${f}: missing ${missing.join(", ") || "webp or jpg"}; re-run npm run photo -- import`);
    else if (!lic.ok) errors.push(`photos/${f}: ${lic.reason}`);
    else if (!meta.credit.author?.trim() || !meta.credit.sourceUrl)
      errors.push(`photos/${f}: credit needs author and sourceUrl`);
    else photos[name] = meta;
  }
  return { photos, errors };
}

/** Copies library photos into the feed (R2 comes with deploy) and returns their player-facing sources. */
export function copyPhotos(
  photos: Record<string, PhotoMeta>,
  from: string,
  to: string,
  url: string,
): Record<string, PhotoSource> {
  const out: Record<string, PhotoSource> = {};
  for (const [name, m] of Object.entries(photos)) {
    mkdirSync(to, { recursive: true });
    for (const f of [m.webp, m.jpg]) copyFileSync(join(from, f), join(to, f));
    out[name] = {
      width: m.width,
      height: m.height,
      description: m.description,
      webp: `${url}/${m.webp}`,
      jpg: `${url}/${m.jpg}`,
      credit: m.credit,
    };
  }
  return out;
}

// ---- sources ------------------------------------------------------------------------------------

/** A file at a free-photo source, with everything needed to judge, credit and download it. */
export type PhotoCandidate = {
  /** The source's id for the file, e.g. "File:Foo.jpg" on Commons. */
  title: string;
  width: number;
  height: number;
  mime: string;
  description: string;
  thumbUrl: string;
  /** A version at most MAX_WIDTH wide (or the original when it is smaller). */
  downloadUrl: string;
  credit: PhotoCredit;
  attributionRequired: boolean;
  license: LicenseVerdict;
};

/**
 * A free-photo source. Only Wikimedia Commons exists; Openverse or Unsplash would implement the same two calls
 * (and must map their licence to a short name that `licenseVerdict` judges).
 */
export interface PhotoProvider {
  readonly label: string;
  search(query: string, limit: number): Promise<PhotoCandidate[]>;
  get(ref: string): Promise<PhotoCandidate>;
}

type Fetch = typeof fetch;
type ExtValue = { value?: string } | undefined;
type CommonsPage = {
  title: string;
  index?: number;
  missing?: boolean;
  imageinfo?: {
    width: number;
    height: number;
    mime: string;
    url: string;
    descriptionurl: string;
    thumburl?: string;
    thumbwidth?: number;
    extmetadata?: Record<string, ExtValue>;
  }[];
};

/** "File:Foo bar.jpg" from a file title (with or without "File:") or a commons.wikimedia.org / upload.wikimedia.org URL. */
export function commonsTitle(ref: string): string {
  let s = ref.trim();
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    const wiki = /\/wiki\/(.+)$/.exec(u.pathname);
    const title = u.searchParams.get("title");
    if (wiki) s = wiki[1]!;
    else if (title) s = title;
    else if (/upload\.wikimedia\.org$/i.test(u.hostname)) {
      const parts = u.pathname.split("/").filter(Boolean);
      // /wikipedia/commons/thumb/a/ab/Foo.jpg/800px-Foo.jpg names the file in its second-last segment
      s = parts[parts.indexOf("thumb") >= 0 ? parts.length - 2 : parts.length - 1] ?? "";
    } else throw new Error(`not a Wikimedia Commons file URL: ${ref}`);
    s = decodeURIComponent(s);
  }
  s = s
    .replace(/_/g, " ")
    .replace(/^(file|image):/i, "")
    .trim();
  if (!s) throw new Error(`no file name in ${JSON.stringify(ref)}`);
  return `File:${s}`;
}

const ext = (m: Record<string, ExtValue> | undefined, k: string) => stripHtml(m?.[k]?.value ?? "");

/** A Commons API page (imageinfo with extmetadata) as a candidate; the licence is judged, not trusted. */
export function commonsCandidate(page: CommonsPage): PhotoCandidate {
  const ii = page.imageinfo?.[0];
  if (page.missing || !ii) throw new Error(`${page.title} does not exist on Wikimedia Commons`);
  const m = ii.extmetadata;
  const nonFree = /^true$/i.test(ext(m, "NonFree"));
  const license = licenseVerdict(ext(m, "LicenseShortName"), nonFree);
  const author = ext(m, "Artist");
  const attributionRequired = !/^false$/i.test(ext(m, "AttributionRequired"));
  const desc =
    ext(m, "ImageDescription") || ext(m, "ObjectName") || page.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
  const licenseUrl = ext(m, "LicenseUrl");
  return {
    title: page.title,
    width: ii.width,
    height: ii.height,
    mime: ii.mime,
    description: oneLine(desc),
    thumbUrl: ii.thumburl ?? ii.url,
    downloadUrl: ii.width > MAX_WIDTH && ii.thumburl ? ii.thumburl : ii.url,
    credit: {
      author: author || (license.ok && (license.kind === "pd" || license.kind === "cc0") ? "unknown author" : ""),
      license: ext(m, "LicenseShortName"),
      ...(licenseUrl ? { licenseUrl: licenseUrl.replace(/^\/\//, "https://") } : {}),
      sourceUrl: ii.descriptionurl,
      source: "Wikimedia Commons",
    },
    attributionRequired,
    license,
  };
}

/** The first sentence of a description, at most 140 characters. */
export function oneLine(s: string, max = 140): string {
  const first = /^(.+?[.!?])(\s|$)/.exec(s)?.[1] ?? s;
  return first.length <= max ? first : `${first.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}

const EXTMETA =
  "LicenseShortName|Artist|Credit|AttributionRequired|LicenseUrl|ImageDescription|ObjectName|NonFree|UsageTerms";

export class CommonsProvider implements PhotoProvider {
  readonly label = "Wikimedia Commons";
  constructor(
    private readonly fetchFn: Fetch = fetch,
    private readonly api = "https://commons.wikimedia.org/w/api.php",
  ) {}

  private async query(params: Record<string, string>): Promise<CommonsPage[]> {
    const q = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      prop: "imageinfo",
      iiprop: "url|size|mime|extmetadata",
      iiextmetadatafilter: EXTMETA,
      ...params,
    });
    const res = await this.fetchFn(`${this.api}?${q}`, {
      headers: { "User-Agent": USER_AGENT, "Api-User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Wikimedia Commons API: HTTP ${res.status}`);
    const body = (await res.json()) as { query?: { pages?: CommonsPage[] }; error?: { info?: string } };
    if (body.error) throw new Error(`Wikimedia Commons API: ${body.error.info ?? "error"}`);
    return body.query?.pages ?? [];
  }

  async search(query: string, limit: number): Promise<PhotoCandidate[]> {
    const pages = await this.query({
      generator: "search",
      gsrsearch: `filetype:bitmap ${query}`,
      gsrnamespace: "6",
      gsrlimit: String(limit),
      iiurlwidth: String(THUMB_WIDTH),
    });
    return pages
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .flatMap((p) => {
        try {
          return [commonsCandidate(p)];
        } catch {
          return [];
        }
      });
  }

  async get(ref: string): Promise<PhotoCandidate> {
    const [page] = await this.query({ titles: commonsTitle(ref), iiurlwidth: String(MAX_WIDTH) });
    if (!page) throw new Error(`no answer from Wikimedia Commons for ${ref}`);
    return commonsCandidate(page);
  }
}

// ---- import -------------------------------------------------------------------------------------

/** Why a candidate may not be imported, or null when it may. */
export function refusal(c: PhotoCandidate): string | null {
  if (!c.license.ok) return `${c.title}: ${c.license.reason}`;
  if (!BITMAPS.includes(c.mime)) return `${c.title}: ${c.mime} is not a photo`;
  if (!c.credit.author) return `${c.title}: no author is stated, so the photo cannot be credited`;
  if (!/^https:\/\//.test(c.credit.sourceUrl)) return `${c.title}: no source page URL to credit`;
  return null;
}

function run(bin: string, args: string[]): string {
  try {
    return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  } catch (e) {
    const err = e as { stderr?: string };
    throw new Error(`${bin} failed: ${(err.stderr ?? String(e)).split("\n").slice(-6).join("\n")}`);
  }
}

/** Size of an image file from ffmpeg's own report. */
function imageSize(bin: string, file: string): { width: number; height: number } {
  let text = "";
  try {
    execFileSync(bin, ["-hide_banner", "-i", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    text = (e as { stderr?: string }).stderr ?? "";
  }
  const v = /Video: .*?(\d{2,5})x(\d{2,5})/.exec(text);
  if (!v) throw new Error(`cannot read the size of ${file}`);
  return { width: Number(v[1]), height: Number(v[2]) };
}

const hasCwebp = () => {
  try {
    execFileSync("cwebp", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/**
 * Re-encodes `input` at most `maxWidth` wide into `<name>.webp` (cwebp, or ffmpeg's libwebp) and `<name>.jpg`
 * (fallback for iOS before 14), metadata stripped. Returns the size.
 */
export function encodePhoto(
  input: string,
  outDir: string,
  name: string,
  maxWidth = MAX_WIDTH,
  bin = ffmpegBin(),
): { width: number; height: number; webp: string; jpg: string } {
  mkdirSync(outDir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "agu-photo-"));
  try {
    const png = join(tmp, "scaled.png");
    run(bin, [
      "-hide_banner",
      "-y",
      "-i",
      input,
      "-vf",
      `scale='min(iw,${maxWidth})':-2:flags=lanczos`,
      "-frames:v",
      "1",
      "-map_metadata",
      "-1",
      png,
    ]);
    const webp = `${name}.webp`;
    const jpg = `${name}.jpg`;
    run(bin, [
      "-hide_banner",
      "-y",
      "-i",
      png,
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "3",
      "-map_metadata",
      "-1",
      join(outDir, jpg),
    ]);
    if (hasCwebp()) run("cwebp", ["-quiet", "-q", "80", "-metadata", "none", png, "-o", join(outDir, webp)]);
    else run(bin, ["-hide_banner", "-y", "-i", png, "-c:v", "libwebp", "-quality", "80", join(outDir, webp)]);
    return { ...imageSize(bin, png), webp, jpg };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function download(url: string, file: string, fetchFn: Fetch): Promise<void> {
  const res = await fetchFn(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} for ${url}`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.startsWith("image/"))
    throw new Error(`download refused: content-type ${JSON.stringify(type)} for ${url} is not an image`);
  const length = res.headers.get("content-length");
  if (length && Number(length) > MAX_DOWNLOAD_BYTES)
    throw new Error(`download refused: ${url} is ${length} bytes, over the ${MAX_DOWNLOAD_BYTES} byte limit`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD_BYTES)
    throw new Error(`download refused: ${url} is ${bytes.length} bytes, over the ${MAX_DOWNLOAD_BYTES} byte limit`);
  writeFileSync(file, bytes);
}

export type ImportOptions = {
  ref: string;
  dir: string;
  name: string;
  description?: string;
  provider: PhotoProvider;
  fetchFn?: Fetch;
  today?: string;
};

/** Looks the file up, refuses anything not free, downloads a sized version and writes `<name>.{webp,jpg,json}` into `dir`. */
export async function importPhoto(o: ImportOptions): Promise<PhotoMeta> {
  if (!NAME.test(o.name)) throw new Error(`--name ${JSON.stringify(o.name)} must be kebab-case, such as arts-sciences`);
  const c = await o.provider.get(o.ref);
  const why = refusal(c);
  if (why) throw new Error(`refused: ${why}. Only CC0, public domain, CC BY and CC BY-SA photos may be imported.`);
  const tmp = mkdtempSync(join(tmpdir(), "agu-photo-dl-"));
  try {
    const raw = join(tmp, "download");
    await download(c.downloadUrl, raw, o.fetchFn ?? fetch);
    const enc = encodePhoto(raw, o.dir, o.name);
    const meta: PhotoMeta = {
      name: o.name,
      description: o.description ? oneLine(o.description) : c.description,
      width: enc.width,
      height: enc.height,
      webp: enc.webp,
      jpg: enc.jpg,
      title: c.title,
      credit: c.credit,
      attributionRequired: c.attributionRequired,
      retrieved: o.today ?? new Date().toISOString().slice(0, 10),
    };
    writeFileSync(join(o.dir, `${o.name}.json`), JSON.stringify(meta, null, 2) + "\n");
    return meta;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- search -------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** The contact sheet page: numbered thumbnails with licence, size, author and title. `thumbs` are data URIs. */
export function searchSheetHtml(query: string, cands: PhotoCandidate[], thumbs: (string | null)[]): string {
  const cells = cands.map((c, i) => {
    const img = thumbs[i] ? `<img src="${thumbs[i]}">` : `<div class="none">no thumbnail</div>`;
    return `<figure>${img}<figcaption><b>${i + 1}</b> ${esc(c.credit.license)} · ${c.width}×${c.height}<br>${esc(c.credit.author)}<br><i>${esc(c.title.replace(/^File:/, ""))}</i></figcaption></figure>`;
  });
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:24px;background:#000;color:#ECEAE3;font:13px system-ui}
    h1{font-size:16px;margin:0 0 12px} .grid{display:grid;grid-template-columns:repeat(4,320px);gap:16px}
    figure{margin:0} img,.none{width:320px;height:220px;object-fit:contain;background:#101112;display:block;outline:1px solid #2B2C2D}
    .none{display:grid;place-items:center;color:#8F8E88} figcaption{margin-top:4px;color:#8F8E88;line-height:1.35;word-break:break-all}
    b{color:#E8CB6A;font-size:15px} i{color:#ECEAE3;font-style:normal}</style>
    <h1>Wikimedia Commons: ${esc(query)} · free licences only · ${cands.length} files</h1>
    <div class="grid">${cells.join("")}</div>`;
}

const slugOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "query";

/** Free candidates for `query` plus the ones hidden because their licence is not free. */
export async function searchPhotos(
  provider: PhotoProvider,
  query: string,
  limit: number,
): Promise<{ free: PhotoCandidate[]; hidden: PhotoCandidate[] }> {
  const all = await provider.search(query, limit);
  return { free: all.filter((c) => refusal(c) === null), hidden: all.filter((c) => refusal(c) !== null) };
}

async function writeSheet(root: string, query: string, cands: PhotoCandidate[], fetchFn: Fetch): Promise<string> {
  const thumbs = await Promise.all(
    cands.map(async (c) => {
      try {
        const res = await fetchFn(c.thumbUrl, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) return null;
        const type = res.headers.get("content-type");
        if (!type?.startsWith("image/")) return null; // thumbnails must be images
        const length = res.headers.get("content-length");
        if (length && Number(length) > MAX_DOWNLOAD_BYTES) return null;
        const buf = await res.arrayBuffer();
        if (buf.byteLength > MAX_DOWNLOAD_BYTES) return null;
        return `data:${type};base64,${Buffer.from(buf).toString("base64")}`;
      } catch {
        return null;
      }
    }),
  );
  const { chromium } = await import("@playwright/test");
  const dir = join(root, ".superpowers/photos");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `search-${slugOf(query)}.png`);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 4 * 320 + 3 * 16 + 48, height: 400 } });
    await page.setContent(searchSheetHtml(query, cands, thumbs));
    await page.screenshot({ path: file, fullPage: true });
  } finally {
    await browser.close();
  }
  return file;
}

// ---- CLI ----------------------------------------------------------------------------------------

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const USAGE = `usage:
  npm run photo -- search "<query>" [--limit 10]
  npm run photo -- import "<Commons file title or URL>" --slug <slug> --name <name> [--desc "<one line>"] [--dir <folder>]`;

/** `npm run photo -- search|import ...`; see USAGE and the Photos section of docs/spec.md. */
export async function main(
  root: string,
  argv = process.argv.slice(2),
  provider: PhotoProvider = new CommonsProvider(),
) {
  try {
    const [cmd, ref] = argv;
    if (cmd === "search" && ref) {
      const limit = Math.min(Math.max(Number(arg(argv, "--limit")) || 10, 1), 50);
      const { free, hidden } = await searchPhotos(provider, ref, limit);
      free.forEach((c, i) =>
        console.log(
          `${String(i + 1).padStart(2)}  ${c.credit.license.padEnd(14)} ${`${c.width}x${c.height}`.padEnd(10)} ${c.credit.author}\n    ${c.title}\n    ${c.description}`,
        ),
      );
      if (hidden.length) console.log(`${hidden.length} hidden: ${hidden.map((c) => refusal(c)).join("; ")}`);
      if (free.length) console.log(`contact sheet: ${await writeSheet(root, ref, free, fetch)}`);
      else console.log("no free photos found; try other words");
      return;
    }
    const slug = arg(argv, "--slug");
    const name = arg(argv, "--name");
    if (cmd !== "import" || !ref || !name || (!slug && !arg(argv, "--dir"))) throw new Error(USAGE);
    const dirArg = arg(argv, "--dir");
    const dir = dirArg
      ? isAbsolute(dirArg)
        ? dirArg
        : resolve(process.env.INIT_CWD ?? process.cwd(), dirArg)
      : contentPaths(root, slug!).photos;
    const meta = await importPhoto({ ref, dir, name, description: arg(argv, "--desc"), provider });
    console.log(
      `${join(dir, name)}: ${meta.width}x${meta.height}, ${meta.credit.license}, by ${meta.credit.author}\n  ${meta.description}\n  credit: ${creditLine(meta.credit)}`,
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
  }
}
