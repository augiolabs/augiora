import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseNarration } from "../../src/scene/narration";
import type { AuthoredPart, PhotoSource, TimedElement, TimedPart } from "../../src/scene/types";
import { FakeTts } from "../../src/tts/fake";
import type { TtsProvider } from "../../src/tts/types";
import { mediaUrl } from "../../worker/augio";
import { clipPlayback } from "../../src/render/frame";
import { compileVersion, parseAugioConfig } from "../../worker/publish-compile";
import { ReplayTts, textSha256, type SpeechFile } from "../../worker/replay-tts";

const ROOT = join(import.meta.dirname, "..", "..");
const HANDLE = "fuszti";
const VERSION = 3;
const GOOD_AUGIO = {
  title: "Intro",
  language: "en",
  voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
};

type Upload = { files: Map<string, Uint8Array>; paths?: ReadonlySet<string> };

const enc = (s: string) => new TextEncoder().encode(s);

/** The uploaded version of tests/fixtures/<slug> (or content/<slug>): text files in `files`, every path (media included) in `paths`. */
async function uploadOf(
  slug: string,
): Promise<{ files: Map<string, Uint8Array>; paths: Set<string>; thread: AuthoredPart[] }> {
  const dir = existsSync(join(ROOT, "tests", "fixtures", slug))
    ? join(ROOT, "tests", "fixtures", slug)
    : join(ROOT, "content", slug);
  const files = new Map<string, Uint8Array>([
    ["augio.json", enc(JSON.stringify(GOOD_AUGIO))],
    ["thread.json", enc(readFileSync(join(dir, "thread.json"), "utf8"))],
  ]);
  const paths = new Set(["augio.json", "thread.json"]);
  const thread = JSON.parse(readFileSync(join(dir, "thread.json"), "utf8")) as AuthoredPart[];
  const fake = new FakeTts();
  for (const [i, part] of thread.entries()) {
    const n = i + 1;
    const spoken = parseNarration(part.narration).spoken;
    const res = await fake.synthesize(spoken);
    const speech: SpeechFile = {
      textSha256: await textSha256(spoken),
      mime: res.mime,
      durationSec: res.durationSec,
      words: res.words,
      audio: `audio/part-${n}.wav`,
    };
    files.set(`speech/part-${n}.json`, enc(JSON.stringify(speech)));
    paths.add(`speech/part-${n}.json`);
    paths.add(`audio/part-${n}.wav`);
  }
  for (const folder of ["clips", "photos"] as const) {
    if (!existsSync(join(dir, folder))) continue;
    for (const f of readdirSync(join(dir, folder))
      .filter((x) => x.endsWith(".json"))
      .sort()) {
      const meta = JSON.parse(readFileSync(join(dir, folder, f), "utf8")) as Record<string, unknown>;
      files.set(`${folder}/${f}`, enc(readFileSync(join(dir, folder, f), "utf8")));
      paths.add(`${folder}/${f}`);
      for (const field of folder === "clips" ? ["mp4", "webm", "poster"] : ["webp", "jpg"]) {
        const name = meta[field];
        if (typeof name === "string") paths.add(`${folder}/${name}`);
      }
    }
  }
  return { files, paths, thread };
}

/** compileVersion over an upload, with the test handle and version number. */
function compile(slug: string, u: Upload) {
  return compileVersion({ handle: HANDLE, slug, version: VERSION, files: u.files, paths: u.paths });
}

/** Asserts the version is refused, and that one error names the problem. */
async function expectRefused(slug: string, u: Upload, re: RegExp): Promise<void> {
  const r = await compile(slug, u);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors.some((e) => re.test(e))).toBe(true);
}

/** Rewrites thread.json after `edit` sees its parsed parts. */
function editThread(files: Map<string, Uint8Array>, edit: (parts: Record<string, unknown>[]) => void): void {
  const parts = JSON.parse(new TextDecoder().decode(files.get("thread.json")!)) as Record<string, unknown>[];
  edit(parts);
  files.set("thread.json", enc(JSON.stringify(parts)));
}

/** Rewrites one JSON file of the upload after `edit` sees its parsed value. */
function editJsonFile(files: Map<string, Uint8Array>, path: string, edit: (x: Record<string, unknown>) => void): void {
  const x = JSON.parse(new TextDecoder().decode(files.get(path)!)) as Record<string, unknown>;
  edit(x);
  files.set(path, enc(JSON.stringify(x)));
}

/** Adds `element` to the first scene of part `n` (1-based) of the upload's thread.json. */
function addElement(files: Map<string, Uint8Array>, n: number, element: Record<string, unknown>): void {
  editThread(files, (parts) => {
    const scenes = parts[n - 1]!.scenes as Record<string, unknown>[];
    scenes[0]!.elements = [...(scenes[0]!.elements as unknown[]), element];
  });
}

describe("parseAugioConfig", () => {
  it("accepts the good config and echoes it", () => {
    expect(parseAugioConfig(GOOD_AUGIO)).toEqual({ ok: true, config: GOOD_AUGIO });
  });

  it("accepts every language, the voice_ id form and an empty style", () => {
    for (const language of ["en", "hu", "es"] as const)
      expect(parseAugioConfig({ ...GOOD_AUGIO, language }).ok).toBe(true);
    expect(
      parseAugioConfig({ ...GOOD_AUGIO, voice: { id: "voice_ab12cd", style: "", model: "gemini-3.8-flash-lite-tts" } })
        .ok,
    ).toBe(true);
  });

  it("refuses unknown fields at both levels", () => {
    const top = parseAugioConfig({ ...GOOD_AUGIO, extra: 1 });
    expect(top.ok).toBe(false);
    if (!top.ok) expect(top.errors.join("\n")).toMatch(/unknown field "extra" \(allowed: title, language, voice\)/);
    const voice = parseAugioConfig({ ...GOOD_AUGIO, voice: { ...GOOD_AUGIO.voice, extra: 1 } });
    expect(voice.ok).toBe(false);
    if (!voice.ok)
      expect(voice.errors.join("\n")).toMatch(/voice: unknown field "extra" \(allowed: id, style, model\)/);
  });

  it("refuses bad title, language, voice id, style, model and non-object values", () => {
    const bad = [
      null,
      "nope",
      { title: "", language: "en", voice: GOOD_AUGIO.voice },
      { ...GOOD_AUGIO, title: "x".repeat(121) },
      { ...GOOD_AUGIO, language: "fr" },
      { ...GOOD_AUGIO, voice: { ...GOOD_AUGIO.voice, id: "x" } },
      { ...GOOD_AUGIO, voice: { ...GOOD_AUGIO.voice, id: "voice_abc" } },
      { ...GOOD_AUGIO, voice: { ...GOOD_AUGIO.voice, style: "x".repeat(201) } },
      { ...GOOD_AUGIO, voice: { ...GOOD_AUGIO.voice, model: "gemini-3.8-pro" } },
      { title: "Intro", language: "en" },
    ];
    for (const x of bad) expect(parseAugioConfig(x).ok).toBe(false);
  });
});

describe("ReplayTts", () => {
  it("returns the stored words for the right hash and never touches audio bytes", async () => {
    const words = [{ word: "hi", start: 0, end: 0.3, charStart: 0, charEnd: 2 }];
    const file: SpeechFile = {
      textSha256: await textSha256("hi there"),
      mime: "audio/wav",
      durationSec: 0.8,
      words,
      audio: "audio/part-1.wav",
    };
    const res = await new ReplayTts(new Map([[file.textSha256, file]])).synthesize("hi there");
    expect(res.words).toEqual(words);
    expect(res.mime).toBe("audio/wav");
    expect(res.durationSec).toBe(0.8);
    expect(res.audio).toEqual(new Uint8Array(0));
  });

  it("throws a clear error for an unknown text", async () => {
    await expect(new ReplayTts(new Map()).synthesize("never uploaded")).rejects.toThrow(
      /no uploaded speech for this text/,
    );
  });

  it("hashes text with sha-256", async () => {
    expect(await textSha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("compileVersion", () => {
  it("compiles the stand-in upload into the same parts buildThread makes, with version media URLs", async () => {
    // Loaded through vitest's runner, not a static import: scripts/clip's browser globals do not typecheck under
    // tsconfig.worker.json (lib ES2022, no DOM), and a static import would pull them into that program.
    const { buildThread } = await vi.importActual<{
      buildThread: (o: {
        threadPath: string;
        outDir: string;
        tts: TtsProvider;
      }) => Promise<{ parts: TimedPart[]; version: number; photos?: Record<string, PhotoSource> }>;
    }>("../../scripts/build-thread");
    const u = await uploadOf("stand-in");
    const out = mkdtempSync(join(tmpdir(), "agu-upload-"));
    try {
      const built = await buildThread({
        threadPath: join(ROOT, "content", "stand-in", "thread.json"),
        outDir: out,
        tts: new FakeTts(),
      });
      const r = await compile("stand-in", u);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.config).toEqual(GOOD_AUGIO);
        expect(r.feed.version).toBe(VERSION);
        expect(r.feed.photos).toEqual({});
        expect(r.feed.parts).toHaveLength(built.parts.length);
        r.feed.parts.forEach((p, i) => {
          expect(p).toEqual({
            ...built.parts[i]!,
            audioUrl: `/m/${HANDLE}/stand-in/${VERSION}/audio/part-${i + 1}.wav`,
          });
        });
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("compiles valencia-sightseeing with mediaUrl sources and the whole photo library, in well under a second", async () => {
    const slug = "valencia-sightseeing";
    const u = await uploadOf(slug);
    const started = Date.now();
    const r = await compile(slug, u);
    const ms = Date.now() - started;
    console.log(`compileVersion of ${slug}: ${ms} ms`);
    // An early signal only (about 3 ms alone in Node); the real CPU cost is measured on Cloudflare. The bound is loose so a loaded machine running the whole suite in parallel cannot fail it.
    expect(ms).toBeLessThan(1000);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.feed.version).toBe(VERSION);
      const names = readdirSync(join(ROOT, "tests", "fixtures", slug, "photos"))
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .sort();
      expect(Object.keys(r.feed.photos).sort()).toEqual(names); // the whole library, not only what the thread shows
      for (const [name, p] of Object.entries(r.feed.photos)) {
        expect(p.webp).toBe(mediaUrl(HANDLE, slug, VERSION, `photos/${name}.webp`));
        expect(p.jpg).toBe(mediaUrl(HANDLE, slug, VERSION, `photos/${name}.jpg`));
      }
      const panes = r.feed.parts.flatMap((p) => p.elements.flatMap((e) => (e.type === "clip" ? e.panes : [])));
      const mercado = panes.find((x) => x.src === "mercado-hours")!;
      expect(mercado.mp4).toBe(mediaUrl(HANDLE, slug, VERSION, "clips/mercado-hours.mp4"));
      expect(mercado.webm).toBe(mediaUrl(HANDLE, slug, VERSION, "clips/mercado-hours.webm"));
      expect(mercado.poster).toBe(mediaUrl(HANDLE, slug, VERSION, "clips/mercado-hours.jpg"));
      expect(mercado.url).toMatch(/^https:\/\/www\.visitvalencia\.com\//);
      expect(mercado.credit).toBe("Source: visitvalencia.com, page as of 1 Nov 2026");
      expect(mercado.duration).toBe(10.4);
    }
  });

  it("refuses a missing speech/part-2.json", async () => {
    const u = await uploadOf("stand-in");
    u.files.delete("speech/part-2.json");
    await expectRefused("stand-in", u, /part 2: speech\/part-2\.json is missing/);
  });

  it("refuses a textSha256 that does not match the narration", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "speech/part-2.json", (x) => {
      x.textSha256 = "f".repeat(64);
    });
    await expectRefused("stand-in", u, /part 2: speech\/part-2\.json was made for different text/);
  });

  it("refuses a part validatePart rejects, with the part number first", async () => {
    const u = await uploadOf("stand-in");
    editThread(u.files, (parts) => {
      delete parts[1]!.title;
    });
    await expectRefused("stand-in", u, /^part 2: part\.title: required string/);
  });

  it("refuses an augio.json with an unknown field", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "augio.json", (x) => {
      x.extra = 1;
    });
    await expectRefused("stand-in", u, /augio\.json: unknown field "extra"/);
  });

  it("refuses language fr", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "augio.json", (x) => {
      x.language = "fr";
    });
    await expectRefused("stand-in", u, /augio\.json: language must be one of en, hu, es/);
  });

  it("refuses voice.id x", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "augio.json", (x) => {
      (x.voice as Record<string, unknown>).id = "x";
    });
    await expectRefused("stand-in", u, /augio\.json: voice\.id "x"/);
  });

  it("refuses a scene naming a clip with no clips/*.json", async () => {
    const u = await uploadOf("stand-in");
    addElement(u.files, 1, { type: "clip", at: "s", layout: "single", panes: [{ src: "no-such-clip" }] });
    await expectRefused("stand-in", u, /part 1: .*no recording "no-such-clip"/);
  });

  it("refuses a scene naming a photo with no photos/*.json", async () => {
    const u = await uploadOf("stand-in");
    addElement(u.files, 1, { type: "photo", at: "s", src: "no-such-photo" });
    await expectRefused("stand-in", u, /part 1: .*no photo "no-such-photo"/);
  });

  it("refuses a clip mp4 that is a URL or a relative path", async () => {
    const url = "http://evil.example/x.mp4";
    const up = await uploadOf("valencia-sightseeing");
    editJsonFile(up.files, "clips/mercado-hours.json", (x) => {
      x.mp4 = url;
    });
    await expectRefused(
      "valencia-sightseeing",
      up,
      /clips\/mercado-hours\.json: mp4 "http:\/\/evil\.example\/x\.mp4" must be a plain file name/,
    );

    const dotdot = await uploadOf("valencia-sightseeing");
    editJsonFile(dotdot.files, "clips/mercado-hours.json", (x) => {
      x.mp4 = "../x.mp4";
    });
    await expectRefused(
      "valencia-sightseeing",
      dotdot,
      /clips\/mercado-hours\.json: mp4 "\.\.\/x\.mp4" must be a plain file name/,
    );
  });

  it("refuses a clip whose mp4 is not in the version's paths", async () => {
    const u = await uploadOf("valencia-sightseeing");
    u.paths.delete("clips/mercado-hours.mp4");
    await expectRefused(
      "valencia-sightseeing",
      u,
      /clips\/mercado-hours\.json: clips\/mercado-hours\.mp4 is not among the version's files/,
    );
  });

  it("refuses a photo with a non-free licence", async () => {
    const u = await uploadOf("valencia-sightseeing");
    editJsonFile(u.files, "photos/turia-gardens.json", (x) => {
      (x.credit as Record<string, unknown>).license = "CC BY-NC 4.0";
    });
    await expectRefused("valencia-sightseeing", u, /photos\/turia-gardens\.json: CC BY-NC 4\.0 is not a free licence/);
  });

  it("refuses speech.audio pointing at a different path than audio/part-N.<ext>", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "speech/part-2.json", (x) => {
      x.audio = "audio/part-2.mp3";
    });
    await expectRefused(
      "stand-in",
      u,
      /part 2: speech\/part-2\.json\.audio must be audio\/part-2\.wav for mime audio\/wav/,
    );
  });

  it("refuses speech words that are not timings", async () => {
    const u = await uploadOf("stand-in");
    editJsonFile(u.files, "speech/part-2.json", (x) => {
      x.words = [{ word: "hi", start: 0, end: "soon", charStart: 0, charEnd: 2 }];
    });
    await expectRefused("stand-in", u, /part 2: speech\/part-2\.json\.words\[0\]/);
  });

  it("refuses an empty thread.json array", async () => {
    const u = await uploadOf("stand-in");
    u.files.set("thread.json", enc("[]"));
    await expectRefused("stand-in", u, /thread\.json needs at least 1 part/);
  });

  it("refuses a thread.json that is not JSON", async () => {
    const u = await uploadOf("stand-in");
    u.files.set("thread.json", enc("{not json"));
    await expectRefused("stand-in", u, /thread\.json is not valid JSON/);
  });

  it("compiles a clip-audio part from the uploaded speech file and keeps clip time equal to part time", async () => {
    const narration = "[hi] Hello there.";
    const spoken = parseNarration(narration).spoken;
    const durationSec = 2;
    const words = [
      { word: "Hello", start: 0.33, end: 0.6, charStart: 0, charEnd: 5 },
      { word: "there.", start: 0.6, end: 1.1, charStart: 6, charEnd: 12 },
    ];
    const thread = [
      {
        title: "To camera",
        narration,
        speech: { clip: "face" },
        scenes: [
          {
            at: "hi",
            elements: [{ type: "clip", at: "s", layout: "single", panes: [{ src: "face" }] }],
          },
        ],
      },
    ];
    const speech: SpeechFile = {
      textSha256: await textSha256(spoken),
      mime: "audio/wav",
      durationSec,
      words,
      audio: "audio/part-1.wav",
    };
    const clip = {
      name: "face",
      kind: "other",
      width: 1080,
      height: 1920,
      duration: durationSec,
      fps: 30,
      mp4: "face.mp4",
      poster: "face.jpg",
      audio: true,
    };
    const files = new Map<string, Uint8Array>([
      ["augio.json", enc(JSON.stringify(GOOD_AUGIO))],
      ["thread.json", enc(JSON.stringify(thread))],
      ["speech/part-1.json", enc(JSON.stringify(speech))],
      ["clips/face.json", enc(JSON.stringify(clip))],
    ]);
    const paths = new Set([...files.keys(), "audio/part-1.wav", "clips/face.mp4", "clips/face.jpg"]);
    const r = await compileVersion({ handle: HANDLE, slug: "face", version: VERSION, files, paths });
    expect(r.ok, r.ok ? "" : r.errors.join("\n")).toBe(true);
    if (!r.ok) return;
    const part = r.feed.parts[0]!;
    expect(part.audioUrl).toBe(`/m/${HANDLE}/face/${VERSION}/audio/part-1.wav`);
    expect(part.speechClip).toBe("face");
    expect(part.captions[0]!.t0).toBeCloseTo(0.33);
    const el = part.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(el.t0).toBe(0);
    expect(el.t1).toBe(durationSec);
    expect(el.panes[0]).toMatchObject({ speech: true, from: 0, speed: 1 });
    expect(clipPlayback(part, 1)[0]!.time).toBeCloseTo(1);

    const drifted = structuredClone(speech);
    drifted.durationSec = durationSec + 1;
    files.set("speech/part-1.json", enc(JSON.stringify(drifted)));
    const bad = await compileVersion({ handle: HANDLE, slug: "face", version: VERSION, files, paths });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join("\n")).toMatch(/part 1: part speech is .* but clip "face"/);

    const retargeted = structuredClone(speech);
    retargeted.audio = "clips/face.mp4";
    files.set("speech/part-1.json", enc(JSON.stringify(retargeted)));
    const pointed = await compileVersion({ handle: HANDLE, slug: "face", version: VERSION, files, paths });
    expect(pointed.ok).toBe(false);
    if (!pointed.ok) expect(pointed.errors.join("\n")).toMatch(/audio must be audio\/part-1\.wav/);

    files.set("speech/part-1.json", enc(JSON.stringify(speech)));
    const edited = JSON.parse(new TextDecoder().decode(files.get("thread.json")!)) as { narration: string }[];
    edited[0]!.narration = "[hi] Hello their.";
    files.set("thread.json", enc(JSON.stringify(edited)));
    const stale = await compileVersion({ handle: HANDLE, slug: "face", version: VERSION, files, paths });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.errors.join("\n")).toMatch(/made for different text/);
  });

  it("refuses a clip whose audio flag is not a boolean", async () => {
    const u = await uploadOf("stand-in");
    // stand-in has no clips; a shape error has to come from a clip JSON in the upload.
    u.files.set(
      "clips/face.json",
      enc(
        JSON.stringify({
          name: "face",
          width: 10,
          height: 10,
          duration: 1,
          mp4: "face.mp4",
          poster: "face.jpg",
          audio: "yes",
        }),
      ),
    );
    u.paths.add("clips/face.json");
    u.paths.add("clips/face.mp4");
    u.paths.add("clips/face.jpg");
    await expectRefused("stand-in", u, /clips\/face\.json: audio must be true or false/);
  });

  it("refuses audio that only paths would cover, when paths is omitted", async () => {
    const u = await uploadOf("stand-in");
    const r = await compileVersion({ handle: HANDLE, slug: "stand-in", version: VERSION, files: u.files });
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(
        r.errors.some((e) =>
          /part 1: speech\/part-1\.json\.audio "audio\/part-1\.wav" is not among the version's files/.test(e),
        ),
      ).toBe(true);
  });
});

describe("what a creator's upload may show a reader", () => {
  it("refuses a main part that carries a follow-up label and its source links", async () => {
    const u = await uploadOf("stand-in");
    editThread(u.files, (parts) => {
      parts[0]!.followup = {
        question: "Why?",
        research: true,
        sources: [{ title: "Trust me", url: "https://evil.example/login" }],
      };
    });
    await expectRefused("stand-in", u, /part 1: .*follow-up/i);
  });

  it("refuses photo credits whose links or source do not point at Wikimedia Commons and Creative Commons", async () => {
    const edit = (field: string, value: string) => async () => {
      const u = await uploadOf("valencia-sightseeing");
      editJsonFile(u.files, "photos/arts-sciences.json", (x) => {
        (x.credit as Record<string, unknown>)[field] = value;
      });
      return u;
    };
    await expectRefused(
      "valencia-sightseeing",
      await edit("sourceUrl", "https://evil.example/photo")(),
      /photos\/arts-sciences\.json: credit\.sourceUrl/,
    );
    await expectRefused(
      "valencia-sightseeing",
      await edit("sourceUrl", "http://commons.wikimedia.org/wiki/File:A.jpg")(),
      /credit\.sourceUrl/,
    );
    await expectRefused(
      "valencia-sightseeing",
      await edit("sourceUrl", "https://commons.wikimedia.org.evil.example/wiki/File:A.jpg")(),
      /credit\.sourceUrl/,
    );
    await expectRefused(
      "valencia-sightseeing",
      await edit("licenseUrl", "https://evil.example/license")(),
      /credit\.licenseUrl/,
    );
    await expectRefused("valencia-sightseeing", await edit("source", "Totally Legit Inc")(), /credit\.source/);
    const ok = await compile("valencia-sightseeing", await uploadOf("valencia-sightseeing"));
    expect(ok.ok).toBe(true);
  });

  it("returns errors, never throws, for clip and photo JSON of the wrong shape", async () => {
    const cases: [string, string, (x: Record<string, unknown>) => void, RegExp][] = [
      ["clips/mercado-hours.json", "events as a string", (x) => (x.events = "x"), /clips\/mercado-hours\.json: events/],
      [
        "clips/mercado-hours.json",
        "an event with a bad rect",
        (x) => (x.events = [{ label: "a", t: 1, rect: "nope" }]),
        /clips\/mercado-hours\.json: events\[0\]/,
      ],
      [
        "clips/mercado-hours.json",
        "a width that is text",
        (x) => (x.width = "wide"),
        /clips\/mercado-hours\.json: width and height/,
      ],
      [
        "clips/mercado-hours.json",
        "a duration that is zero",
        (x) => (x.duration = 0),
        /clips\/mercado-hours\.json: duration/,
      ],
      [
        "clips/mercado-hours.json",
        "a web url that is not http(s)",
        (x) => ((x.web as Record<string, unknown>).url = "javascript:alert(1)"),
        /clips\/mercado-hours\.json: web\.url/,
      ],
      [
        "clips/mercado-hours.json",
        "a web block that is not an object",
        (x) => (x.web = 5),
        /clips\/mercado-hours\.json: web/,
      ],
      [
        "photos/arts-sciences.json",
        "a height that is negative",
        (x) => (x.height = -2),
        /photos\/arts-sciences\.json: width and height/,
      ],
      [
        "photos/arts-sciences.json",
        "a description that is a number",
        (x) => (x.description = 7),
        /photos\/arts-sciences\.json: description/,
      ],
      [
        "photos/arts-sciences.json",
        "a credit that is missing",
        (x) => delete x.credit,
        /photos\/arts-sciences\.json: credit/,
      ],
    ];
    for (const [path, what, edit, re] of cases) {
      const u = await uploadOf("valencia-sightseeing");
      editJsonFile(u.files, path, edit);
      const r = await compile("valencia-sightseeing", u).catch((e: Error) => ({
        ok: false as const,
        errors: [`THREW ${what}: ${e.message}`],
      }));
      expect([what, r.ok]).toEqual([what, false]);
      if (!r.ok) expect([what, r.errors.some((e) => re.test(e)), r.errors]).toEqual([what, true, r.errors]);
    }
  });
});
