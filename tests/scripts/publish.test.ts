import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleVersion, main, nextVersion, uploadVersion } from "../../scripts/publish";
import { parseNarration } from "../../src/scene/narration";
import type { AuthoredPart } from "../../src/scene/types";
import { FakeTts } from "../../src/tts/fake";
import { contentTypeFor } from "../../worker/augio";
import { compileVersion } from "../../worker/publish-compile";
import { textSha256 } from "../../worker/replay-tts";

const ROOT = join(import.meta.dirname, "..", "..");
const FIXTURES = join(ROOT, "tests", "fixtures");
const API = "https://x.test";
const TOKEN = "tok-1234567890abcdef";
const enc = (s: string) => new TextEncoder().encode(s);
const sha256Hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** The manifest the platform checks, for upload tests that do not assemble a real version first. */
const manifestOf = (files: Map<string, Uint8Array>) => ({
  files: [...files].map(([path, bytes]) => ({
    path,
    size: bytes.length,
    sha256: sha256Hex(bytes),
    contentType: contentTypeFor(path)!,
  })),
});

/** The clip names the thread's scenes play: buildThread's "used" set. */
const usedClips = (thread: unknown[]): Set<string> =>
  new Set(
    (thread as AuthoredPart[]).flatMap((p) =>
      p.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((x) => x.src) : []))),
    ),
  );

/** The text files of an assembled version (what the platform reads at publish), with every path so media resolves. */
const textsOf = (files: Map<string, Uint8Array>) => {
  const texts = new Map([...files].filter(([p]) => p.endsWith(".json") || p.endsWith(".md")));
  return { files: texts, paths: new Set(files.keys()) as ReadonlySet<string> };
};

/** A fetch that records every call and lets `respond` answer each one. */
function recordFetch(respond: (url: string, method: string) => Response) {
  const calls: { method: string; url: string; headers: Headers; body: unknown }[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, headers: new Headers(init?.headers), body: init?.body });
    return respond(url, method);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

/** The API answering every file PUT with 204 and the publish POST with a link. */
const okApi = () =>
  recordFetch((url) =>
    url.endsWith("/publish")
      ? Response.json({ link: "/fuszti/intro", version: 1 })
      : new Response(null, { status: 204 }),
  );

/** A fetch that answers every call with `status` and the JSON `body`. */
const failApi = (status: number, body: unknown) => recordFetch(() => Response.json(body, { status }));

/** A fetch that answers the augio list with `rows`. */
const listApi = (rows: unknown) => recordFetch(() => Response.json(rows));

/** The message a rejected promise carries, or "" when it resolves. */
const messageOf = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e) => (e as Error).message,
  );

describe("the knowledge folder", { timeout: 30_000 }, () => {
  /** A temporary copy of the stand-in with `knowledge/` holding `files` (path to bytes or text). */
  function withKnowledge(files: Record<string, string | Uint8Array>): { contentDir: string; done: () => void } {
    const root = mkdtempSync(join(tmpdir(), "agu-knowledge-"));
    const dir = join(root, "content", "stand-in");
    cpSync(join(ROOT, "content", "stand-in"), dir, { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      const at = join(dir, "knowledge", rel);
      mkdirSync(join(at, ".."), { recursive: true });
      writeFileSync(at, body);
    }
    return { contentDir: join(root, "content"), done: () => rmSync(root, { recursive: true, force: true }) };
  }

  it("packs text files into knowledge.json, skips .git, node_modules and binary files, and names the skipped", async () => {
    const k = withKnowledge({
      "src/agent/loop.ts": "export {};\n",
      "README.md": "# Repo",
      ".github/workflows/main.yml": "on: push",
      ".git/config": "[core]",
      "node_modules/x/index.js": "module.exports = 1;",
      "logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0xff]),
    });
    try {
      const r = await assembleVersion({ root: ROOT, slug: "stand-in", tts: new FakeTts(), contentDir: k.contentDir });
      const bundle = JSON.parse(new TextDecoder().decode(r.files.get("knowledge.json")!));
      expect(bundle).toEqual({
        format: 1,
        files: [
          { path: ".github/workflows/main.yml", text: "on: push" },
          { path: "README.md", text: "# Repo" },
          { path: "src/agent/loop.ts", text: "export {};\n" },
        ],
      });
      expect(r.skipped).toEqual(["logo.png (not text)"]);
      expect(r.manifest.files.find((f) => f.path === "knowledge.json")?.contentType).toBe("application/json");
    } finally {
      k.done();
    }
  });

  it("leaves out files named like secrets and names them, keeping templates like .env.example", async () => {
    const k = withKnowledge({ "app/.env": "TOKEN=1", "app/.env.example": "TOKEN=", "keys/server.pem": "x" });
    try {
      const r = await assembleVersion({ root: ROOT, slug: "stand-in", tts: new FakeTts(), contentDir: k.contentDir });
      const bundle = JSON.parse(new TextDecoder().decode(r.files.get("knowledge.json")!));
      expect(bundle.files.map((f: { path: string }) => f.path)).toEqual(["app/.env.example"]);
      expect(r.skipped).toEqual(["app/.env (an environment file)", "keys/server.pem (a key file)"]);
    } finally {
      k.done();
    }
  });

  it("stops on a token inside a file before any voice call, naming the line", async () => {
    const k = withKnowledge({ "src/conf.ts": `const ok = 1;\nconst key = "AKIA${"IOSFODNN7EXAMPLE"}";` });
    let voiced = 0;
    const tts = { synthesize: async (t: string) => (voiced++, new FakeTts().synthesize(t)) };
    try {
      await expect(assembleVersion({ root: ROOT, slug: "stand-in", tts, contentDir: k.contentDir })).rejects.toThrow(
        "knowledge/: src/conf.ts:2: looks like an AWS access key; remove it before uploading",
      );
      expect(voiced).toBe(0);
    } finally {
      k.done();
    }
  });

  it("packs augiora's own repository, the codebase augio's material", async () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    const k = withKnowledge({});
    try {
      const dir = join(k.contentDir, "stand-in", "knowledge");
      for (const p of tracked) {
        mkdirSync(join(dir, p, ".."), { recursive: true });
        cpSync(join(ROOT, p), join(dir, p));
      }
      const r = await assembleVersion({ root: ROOT, slug: "stand-in", tts: new FakeTts(), contentDir: k.contentDir });
      const bundle = JSON.parse(new TextDecoder().decode(r.files.get("knowledge.json")!)) as { files: unknown[] };
      expect(bundle.files.length + r.skipped.length).toBe(tracked.length);
      expect(r.skipped.every((s) => s.endsWith("(not text)"))).toBe(true);
      expect(bundle.files.length).toBeGreaterThan(200);
    } finally {
      k.done();
    }
  });
});

// These tests read the whole valencia-sightseeing library (tens of MB of media) several times, which the default
// 5 s budget cannot survive when the full suite's workers compete for the machine; suites cascade options to tests.
describe("assembleVersion", { timeout: 30_000 }, () => {
  it("builds exactly the stand-in version, and the manifest tells the truth about every file", async () => {
    const { files, manifest } = await assembleVersion({ root: ROOT, slug: "stand-in", tts: new FakeTts() });
    expect([...files.keys()].sort()).toEqual([
      "audio/part-1.wav",
      "audio/part-2.wav",
      "audio/part-3.wav",
      "augio.json",
      "curated/source.md",
      "speech/part-1.json",
      "speech/part-2.json",
      "speech/part-3.json",
      "thread.json",
    ]);
    expect(manifest.files).toHaveLength(files.size);
    for (const f of manifest.files) {
      const bytes = files.get(f.path)!;
      expect(f).toEqual({
        path: f.path,
        size: bytes.length,
        sha256: sha256Hex(bytes),
        contentType: contentTypeFor(f.path),
      });
    }
    expect(new TextDecoder().decode(files.get("augio.json")!)).toBe(
      readFileSync(join(ROOT, "content/stand-in/augio.json"), "utf8"),
    );
    const parts = JSON.parse(new TextDecoder().decode(files.get("thread.json")!)) as AuthoredPart[];
    for (const n of [1, 2, 3]) {
      const spoken = parseNarration(parts[n - 1]!.narration).spoken;
      const r = await new FakeTts().synthesize(spoken);
      expect(JSON.parse(new TextDecoder().decode(files.get(`speech/part-${n}.json`)!))).toEqual({
        textSha256: await textSha256(spoken),
        mime: r.mime,
        durationSec: r.durationSec,
        words: r.words,
        audio: `audio/part-${n}.wav`,
      });
      expect(files.get(`audio/part-${n}.wav`)).toEqual(r.audio);
    }
  });

  it("compiles with the Worker's own compileVersion: stand-in", async () => {
    const { files } = await assembleVersion({ root: ROOT, slug: "stand-in", tts: new FakeTts() });
    const r = await compileVersion({ handle: "fuszti", slug: "stand-in", version: 1, ...textsOf(files) });
    expect(r.ok, r.ok ? "" : r.errors.join("\n")).toBe(true);
    if (r.ok) {
      expect(r.feed.parts).toHaveLength(3);
      expect(r.feed.parts.map((p) => p.audioUrl)).toEqual([
        "/m/fuszti/stand-in/1/audio/part-1.wav",
        "/m/fuszti/stand-in/1/audio/part-2.wav",
        "/m/fuszti/stand-in/1/audio/part-3.wav",
      ]);
    }
  });

  it("holds exactly the clips the thread plays, the whole photo library with their media, and compiles with the Worker", async () => {
    const slug = "valencia-sightseeing";
    const dir = join(FIXTURES, slug);
    const thread = JSON.parse(readFileSync(join(dir, "thread.json"), "utf8")) as AuthoredPart[];
    const { files } = await assembleVersion({ root: ROOT, slug, tts: new FakeTts(), contentDir: FIXTURES });
    const names = (prefix: string) =>
      [...files.keys()]
        .filter((p) => p.startsWith(`${prefix}/`) && p.endsWith(".json"))
        .map((p) => p.slice(prefix.length + 1, -".json".length))
        .sort();
    expect(names("clips")).toEqual([...usedClips(thread)].sort());
    expect(names("photos")).toEqual(
      readdirSync(join(dir, "photos"))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .sort(),
    );
    for (const name of usedClips(thread)) {
      const m = JSON.parse(readFileSync(join(dir, "clips", `${name}.json`), "utf8")) as {
        mp4: string;
        webm?: string;
        poster: string;
      };
      for (const f of [m.mp4, m.webm, m.poster]) if (f) expect(files.has(`clips/${f}`)).toBe(true);
    }
    for (const name of names("photos")) {
      const m = JSON.parse(readFileSync(join(dir, "photos", `${name}.json`), "utf8")) as { webp: string; jpg: string };
      expect(files.has(`photos/${m.webp}`)).toBe(true);
      expect(files.has(`photos/${m.jpg}`)).toBe(true);
    }
    const r = await compileVersion({ handle: "fuszti", slug, version: 4, ...textsOf(files) });
    expect(r.ok, r.ok ? "" : r.errors.join("\n")).toBe(true);
  });

  it("ships a recording the thread never plays when the creator opened it to follow-ups", async () => {
    const slug = "valencia-sightseeing";
    const root = mkdtempSync(join(tmpdir(), "agu-publish-"));
    const dir = join(root, "content", slug);
    mkdirSync(join(root, "content"), { recursive: true });
    cpSync(join(FIXTURES, slug), dir, { recursive: true });
    try {
      const meta = JSON.parse(readFileSync(join(dir, "clips", "serranos-gate.json"), "utf8")) as Record<
        string,
        unknown
      >;
      writeFileSync(
        join(dir, "clips", "spare.json"),
        JSON.stringify({
          ...meta,
          name: "spare",
          mp4: "spare.mp4",
          webm: "spare.webm",
          poster: "spare.jpg",
          followups: "silent",
        }),
      );
      for (const ext of ["mp4", "webm", "jpg"])
        cpSync(join(dir, "clips", `serranos-gate.${ext}`), join(dir, "clips", `spare.${ext}`));
      const { files } = await assembleVersion({ root, slug, tts: new FakeTts(), contentDir: join(root, "content") });
      expect(
        ["clips/spare.json", "clips/spare.mp4", "clips/spare.webm", "clips/spare.jpg"].every((p) => files.has(p)),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips a clip the thread never plays but ships every photo, and refuses a media JSON naming a path", async () => {
    const slug = "valencia-sightseeing";
    const root = mkdtempSync(join(tmpdir(), "agu-publish-"));
    const dir = join(root, "content", slug);
    mkdirSync(join(root, "content"), { recursive: true });
    cpSync(join(FIXTURES, slug), dir, { recursive: true });
    try {
      // a full clip the thread never plays: the version must not carry it
      const unusedClip = {
        name: "unused-clip",
        kind: "other",
        width: 640,
        height: 360,
        duration: 1,
        mp4: "unused-clip.mp4",
        poster: "unused-clip.jpg",
      };
      writeFileSync(join(dir, "clips", "unused-clip.json"), JSON.stringify(unusedClip));
      writeFileSync(join(dir, "clips", "unused-clip.mp4"), enc("mp4"));
      writeFileSync(join(dir, "clips", "unused-clip.jpg"), enc("jpg"));
      // a full photo the thread never shows: the whole library ships, so it is included
      const turia = JSON.parse(readFileSync(join(dir, "photos", "turia-gardens.json"), "utf8")) as Record<
        string,
        unknown
      >;
      writeFileSync(
        join(dir, "photos", "unused-photo.json"),
        JSON.stringify({ ...turia, name: "unused-photo", webp: "unused-photo.webp", jpg: "unused-photo.jpg" }),
      );
      cpSync(join(dir, "photos", "turia-gardens.webp"), join(dir, "photos", "unused-photo.webp"));
      cpSync(join(dir, "photos", "turia-gardens.jpg"), join(dir, "photos", "unused-photo.jpg"));

      const thread = JSON.parse(readFileSync(join(dir, "thread.json"), "utf8")) as AuthoredPart[];
      const { files } = await assembleVersion({ root, slug, tts: new FakeTts() });
      const expected = new Set<string>(["augio.json", "thread.json", "curated/brief.md", "curated/source.md"]);
      for (let n = 1; n <= thread.length; n++) {
        expected.add(`speech/part-${n}.json`);
        expected.add(`audio/part-${n}.wav`);
      }
      for (const name of usedClips(thread)) {
        const m = JSON.parse(readFileSync(join(dir, "clips", `${name}.json`), "utf8")) as {
          mp4: string;
          webm?: string;
          poster: string;
        };
        expected.add(`clips/${name}.json`);
        for (const f of [m.mp4, m.webm, m.poster]) if (f) expected.add(`clips/${f}`);
      }
      for (const f of readdirSync(join(dir, "photos")).filter((f) => f.endsWith(".json"))) {
        const m = JSON.parse(readFileSync(join(dir, "photos", f), "utf8")) as {
          name: string;
          webp: string;
          jpg: string;
        };
        expected.add(`photos/${m.name}.json`);
        expected.add(`photos/${m.webp}`);
        expected.add(`photos/${m.jpg}`);
      }
      expect([...files.keys()].sort()).toEqual([...expected].sort()); // unused-clip out, unused-photo in

      // a path-like media name stops the assembly, so nothing is ever uploaded
      const mercado = join(dir, "clips", "mercado-hours.json");
      const mercadoText = readFileSync(mercado, "utf8");
      const clipWithPath = JSON.parse(mercadoText) as Record<string, unknown>;
      clipWithPath.mp4 = "../x.mp4";
      writeFileSync(mercado, JSON.stringify(clipWithPath));
      expect(await messageOf(assembleVersion({ root, slug, tts: new FakeTts() }))).toMatch(
        /mercado-hours\.json: mp4 "\.\.\/x\.mp4" must be a plain file name, not a path/,
      );
      writeFileSync(mercado, mercadoText);

      const turiaJson = join(dir, "photos", "turia-gardens.json");
      const turiaText = readFileSync(turiaJson, "utf8");
      const photoWithPath = JSON.parse(turiaText) as Record<string, unknown>;
      photoWithPath.webp = "../x.webp";
      writeFileSync(turiaJson, JSON.stringify(photoWithPath));
      expect(await messageOf(assembleVersion({ root, slug, tts: new FakeTts() }))).toMatch(
        /turia-gardens\.json: webp "\.\.\/x\.webp" must be a plain file name, not a path/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("uploadVersion", () => {
  it("PUTs each file with the exact headers and one publish POST with the manifest, and returns the link", async () => {
    const files = new Map<string, Uint8Array>([
      ["augio.json", enc("{}")],
      ["speech/part-1.json", enc("{}")],
      ["audio/part-1.wav", new Uint8Array([1, 2, 3, 4])],
    ]);
    const manifest = manifestOf(files);
    const { fn, calls } = okApi();
    const r = await uploadVersion({ api: API, token: TOKEN, slug: "intro", version: 2, files, manifest, fetchFn: fn });
    expect(r).toEqual({ link: "/fuszti/intro" });
    expect(calls).toHaveLength(files.size + 1);
    for (const [path, bytes] of files) {
      const call = calls.shift()!;
      expect([call.method, call.url]).toEqual(["PUT", `${API}/api/creator/augios/intro/versions/2/files/${path}`]);
      expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(call.headers.get("x-content-sha256")).toBe(sha256Hex(bytes));
      expect(call.headers.get("content-length")).toBe(String(bytes.length));
      expect(call.headers.get("content-type")).toBe("application/octet-stream");
      expect(call.body).toEqual(bytes);
    }
    const publish = calls[0]!;
    expect([publish.method, publish.url]).toEqual(["POST", `${API}/api/creator/augios/intro/versions/2/publish`]);
    expect(publish.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(publish.body as string)).toEqual({ manifest });
  });

  it("throws naming the file, the status and the server's words when a PUT fails; never the token", async () => {
    const files = new Map<string, Uint8Array>([["augio.json", enc("{}")]]);
    const { fn } = failApi(409, { error: "version_order", message: "the next version is 2" });
    const msg = await messageOf(
      uploadVersion({
        api: API,
        token: TOKEN,
        slug: "intro",
        version: 1,
        files,
        manifest: manifestOf(files),
        fetchFn: fn,
      }),
    );
    expect(msg).toContain("augio.json");
    expect(msg).toContain("409");
    expect(msg).toContain("version_order");
    expect(msg).toContain("the next version is 2");
    expect(msg).not.toContain(TOKEN);
  });

  it("lists the server's errors one per line when the publish is refused with 422", async () => {
    const files = new Map<string, Uint8Array>([["augio.json", enc("{}")]]);
    const errors = ["part 1: speech/part-1.json is missing", "photos/turia-gardens.json: no licence stated"];
    const { fn } = recordFetch((url) =>
      url.endsWith("/publish")
        ? Response.json({ error: "invalid", errors }, { status: 422 })
        : new Response(null, { status: 204 }),
    );
    const msg = await messageOf(
      uploadVersion({
        api: API,
        token: TOKEN,
        slug: "intro",
        version: 1,
        files,
        manifest: manifestOf(files),
        fetchFn: fn,
      }),
    );
    expect(msg).toContain("422");
    const lines = msg.split("\n");
    for (const e of errors) expect(lines.some((l) => l.includes(e))).toBe(true);
    expect(msg).not.toContain(TOKEN);
  });
});

describe("nextVersion", () => {
  it("is 1 for a slug the platform does not know, asking the API with the token", async () => {
    const { fn, calls } = listApi([{ slug: "other", status: "live", version: 9 }]);
    expect(await nextVersion(API, TOKEN, "intro", fn)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${API}/api/creator/augios`);
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("is one past the slug's listed version", async () => {
    const { fn } = listApi([
      { slug: "other", status: "live", version: 9 },
      { slug: "intro", status: "live", version: 3 },
    ]);
    expect(await nextVersion(API, TOKEN, "intro", fn)).toBe(4);
  });

  it("is 1 again when the listed version is null", async () => {
    const { fn } = listApi([{ slug: "intro", status: "hidden", version: null }]);
    expect(await nextVersion(API, TOKEN, "intro", fn)).toBe(1);
  });
});

describe("main", () => {
  it("--dry with the fake voice fetches nothing and prints a character count", async () => {
    const { fn, calls } = listApi([]);
    const lines: string[] = [];
    const log = console.log;
    console.log = (m: string) => lines.push(m);
    try {
      await main(ROOT, ["--slug", "stand-in", "--dry", "--voice", "fake"], fn);
    } finally {
      console.log = log;
    }
    expect(calls).toHaveLength(0);
    expect(lines.join("\n")).toMatch(/\d+ characters/);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it("without a token says what to set, touches no network and fails", async () => {
    const prevToken = process.env.AUGIO_TOKEN;
    const prevApi = process.env.AUGIO_API;
    delete process.env.AUGIO_TOKEN;
    delete process.env.AUGIO_API;
    const { fn, calls } = listApi([]);
    // A root of its own: the real repo root may hold the owner's .env.augio with a live token.
    const bare = mkdtempSync(join(tmpdir(), "publish-bare-"));
    cpSync(join(ROOT, "content/stand-in"), join(bare, "content/stand-in"), { recursive: true });
    const errors: string[] = [];
    const err = console.error;
    console.error = (m: string) => errors.push(m);
    try {
      await main(bare, ["--slug", "stand-in", "--api", API], fn);
    } finally {
      console.error = err;
      rmSync(bare, { recursive: true, force: true });
      if (prevToken !== undefined) process.env.AUGIO_TOKEN = prevToken;
      if (prevApi !== undefined) process.env.AUGIO_API = prevApi;
    }
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;
    expect(calls).toHaveLength(0);
    expect(errors.join("\n")).toMatch(/AUGIO_TOKEN/);
  });
});
