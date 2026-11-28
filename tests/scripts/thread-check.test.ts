import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keyframes } from "../../scripts/frame-sheet";
import {
  GROUNDING_FILES,
  checkThread,
  claimTable,
  contentPaths,
  groundingProblems,
  groundingSources,
  threadSlugs,
} from "../../scripts/thread-check";
import type { AuthoredPart } from "../../src/scene/types";

const SOURCE = `# Setup
You need Node.js 18 or newer and about 5 minutes. Plan for 3-5 iterations.
Install BookStack with:

\`\`\`bash
npm install -g @anthropic-ai/claude-code
\`\`\`
`;

const part = (narration: string, scenes: AuthoredPart["scenes"] = [{ at: "a", elements: [] }]): AuthoredPart => ({
  title: "t",
  narration,
  scenes,
});
const text = (t: string) => ({
  type: "text" as const,
  at: "s",
  x: 60,
  y: 400,
  text: t,
  size: 40,
  color: "ink" as const,
});

describe("groundingProblems", () => {
  it("accepts numbers, names, spoken numbers and code lines that the source has", () => {
    const p = part("[a]You need {Node 18|Node eighteen} and five minutes. Then three rounds, with BookStack.", [
      {
        at: "a",
        elements: [
          text("Node.js 18 or newer"),
          { type: "code", at: "s", x: 60, y: 600, w: 960, lines: ["npm install -g @anthropic-ai/claude-code"] },
        ],
      },
    ]);
    expect(groundingProblems([p], SOURCE)).toEqual([]);
  });

  it("rejects a number, a name, a number word and a code line the source does not have", () => {
    const p = part("[a]You need {Node 20|Node twenty} and seven minutes with Docker.", [
      {
        at: "a",
        elements: [
          text("about 9 minutes"),
          { type: "code", at: "s", x: 60, y: 600, w: 960, lines: ["brew install claude"] },
        ],
      },
    ]);
    const errors = groundingProblems([p], SOURCE);
    expect(errors.some((e) => e.includes("number 20"))).toBe(true);
    expect(errors.some((e) => e.includes('"seven"'))).toBe(true);
    expect(errors.some((e) => e.includes('"Docker"'))).toBe(true);
    expect(errors.some((e) => e.includes("number 9"))).toBe(true);
    expect(errors.some((e) => e.includes('"brew install claude"'))).toBe(true);
  });

  it("does not read a number inside a longer one as grounded", () => {
    expect(groundingProblems([part("[a]It takes 1 minute.")], "Version 18 and 10.15.")).toEqual([
      expect.stringContaining("number 1 "),
    ]);
  });

  it("skips ordinary capitalised words at the start of a sentence", () => {
    expect(groundingProblems([part("[a]Here we go. Then it works?")], "nothing")).toEqual([]);
  });
});

describe("grounding sources", () => {
  it("reads source.md, brief.md and changed-since.md of a slug, and no other file", () => {
    const root = mkdtempSync(join(tmpdir(), "agu-sources-"));
    const dir = join(root, "content", "post");
    mkdirSync(dir, { recursive: true });
    for (const f of ["source.md", "brief.md", "changed-since.md", "habits.md", "notes.md"])
      writeFileSync(join(dir, f), `text of ${f}`);
    expect(GROUNDING_FILES).toEqual(["source.md", "brief.md", "changed-since.md"]);
    expect(groundingSources(root, "post")).toEqual([
      { file: "source.md", text: "text of source.md" },
      { file: "brief.md", text: "text of brief.md" },
      { file: "changed-since.md", text: "text of changed-since.md" },
    ]);
  });

  it("skips grounding files the slug does not have", () => {
    const root = mkdtempSync(join(tmpdir(), "agu-sources-"));
    mkdirSync(join(root, "content", "post"), { recursive: true });
    writeFileSync(join(root, "content", "post", "source.md"), "p");
    expect(groundingSources(root, "post").map((s) => s.file)).toEqual(["source.md"]);
  });

  it("grounds a fact found in any listed source, and only there", () => {
    const sources = [
      { file: "source.md", text: SOURCE },
      { file: "changed-since.md", text: "It drives your real Chrome or Edge, in about 5 minutes." },
    ];
    expect(groundingProblems([part("[a]It drives Chrome or Edge, with BookStack.")], sources)).toEqual([]);
    expect(groundingProblems([part("[a]It drives Chrome or Edge, with BookStack.")], SOURCE)).toHaveLength(2);
    expect(groundingProblems([part("[a]Then add Docker.")], sources)).toEqual([expect.stringContaining('"Docker"')]);
  });

  it("names the file of the closest line in the claim table", () => {
    const rows = claimTable(
      [part("[a]Claude can drive your real Chrome browser.")],
      [
        { file: "source.md", text: SOURCE },
        { file: "changed-since.md", text: "Claude Code can drive your real Chrome or Edge." },
      ],
    );
    expect(rows[0]).toMatchObject({
      file: "changed-since.md",
      best: "Claude Code can drive your real Chrome or Edge.",
    });
  });
});

describe("claimTable", () => {
  it("pairs each narration sentence with its closest source line", () => {
    const rows = claimTable([part("[a]You need about five minutes. Plan for several iterations.")], SOURCE);
    expect(rows.map((r) => r.sentence)).toEqual(["You need about five minutes.", "Plan for several iterations."]);
    expect(rows[1]!.best).toContain("iterations");
    expect(rows[1]!.overlap).toBeGreaterThan(0.5);
  });
});

describe("checkThread", () => {
  const long = (extra = "") =>
    `[a]You need Node.js 18 or newer and about 5 minutes. ${"Plan for 3-5 iterations. ".repeat(24)}[b]Then install it.${extra}`;
  const scenes = [
    { at: "a", elements: [] },
    { at: "b", elements: [] },
  ];

  it("passes a valid, grounded part of the right length", () => {
    const r = checkThread([part(long(), scenes)], SOURCE, { parts: 1 });
    expect(r.errors).toEqual([]);
    expect(r.parts[0]!.seconds).toBeGreaterThan(30);
  });

  it("reports the part count, length, scene count, style and schema problems", () => {
    const r = checkThread([part("[a]Short."), part("[a]Short and AMAZING!!"), { title: "x" }], SOURCE, { parts: 4 });
    const all = r.errors.join("\n");
    expect(all).toContain("3 parts, expected 4");
    expect(all).toContain("keep it within 30-60 s");
    expect(all).toContain("at least 2");
    expect(all).toContain("exclamation");
    expect(all).toContain("part 3 part.narration: required string");
  });

  it("rejects a non-array thread", () => {
    expect(checkThread({}, SOURCE).errors).toEqual(["thread.json must be an array of parts"]);
  });
});

describe("content paths", () => {
  it("accepts kebab-case slugs only", () => {
    expect(contentPaths("/r", "my-post").thread).toBe("/r/content/my-post/thread.json");
    for (const bad of ["../x", "My_Post", "", "a/b"]) expect(() => contentPaths("/r", bad)).toThrow(/kebab-case/);
  });

  it("lists slugs that have both source.md and thread.json", () => {
    const root = mkdtempSync(join(tmpdir(), "agu-slugs-"));
    for (const [slug, files] of [
      ["b-post", ["source.md", "thread.json"]],
      ["a-post", ["source.md", "thread.json"]],
      ["draft", ["source.md"]],
    ] as const) {
      mkdirSync(join(root, "content", slug), { recursive: true });
      for (const f of files) writeFileSync(join(root, "content", slug, f), "x");
    }
    const prev = process.env.AUGIO_CONTENT_DIR;
    delete process.env.AUGIO_CONTENT_DIR;
    try {
      expect(threadSlugs(root)).toEqual(["a-post", "b-post"]);
    } finally {
      if (prev === undefined) delete process.env.AUGIO_CONTENT_DIR;
      else process.env.AUGIO_CONTENT_DIR = prev;
    }
  });

  it("lists slugs from AUGIO_CONTENT_DIR, not <root>/content, when that variable is set", () => {
    const root = mkdtempSync(join(tmpdir(), "agu-slugs-"));
    const workspace = mkdtempSync(join(tmpdir(), "agu-ws-"));
    const write = (dir: string, slug: string, files: readonly string[]) => {
      mkdirSync(join(dir, slug), { recursive: true });
      for (const f of files) writeFileSync(join(dir, slug, f), "x");
    };
    write(join(root, "content"), "repo-only", ["source.md", "thread.json"]);
    write(workspace, "workspace-augio", ["source.md", "thread.json"]);
    write(workspace, "draft", ["source.md"]);

    const prev = process.env.AUGIO_CONTENT_DIR;
    process.env.AUGIO_CONTENT_DIR = workspace;
    try {
      expect(threadSlugs(root)).toEqual(["workspace-augio"]);
      expect(contentPaths(root, "workspace-augio").thread).toBe(join(workspace, "workspace-augio", "thread.json"));
      expect(threadSlugs(root, join(root, "content"))).toEqual(["repo-only"]);
    } finally {
      if (prev === undefined) delete process.env.AUGIO_CONTENT_DIR;
      else process.env.AUGIO_CONTENT_DIR = prev;
    }
  });
});

describe("npm run thread --slug", () => {
  const root = join(import.meta.dirname, "..", "..");
  it.each([
    [["--slug", "Bad_Slug"], /kebab-case/],
    [["--slug", "no-such-post"], /no thread at content\/no-such-post\/thread.json/],
  ])("refuses %j before building anything", async (argv, msg) => {
    const { main } = await import("../../scripts/build-thread");
    const errors: string[] = [];
    const orig = console.error;
    console.error = (m: string) => errors.push(m);
    try {
      await main(root, argv);
    } finally {
      console.error = orig;
    }
    expect(process.exitCode).toBe(2);
    process.exitCode = 0;
    expect(errors.join("\n")).toMatch(msg);
  });
});

describe("npm run thread --out", () => {
  it("writes the feed into the given folder, not public/feed", async () => {
    const { main } = await import("../../scripts/build-thread");
    const root = join(import.meta.dirname, "..", "..");
    const out = mkdtempSync(join(tmpdir(), "agu-out-"));
    const log = console.log;
    console.log = () => {};
    try {
      await main(root, ["--slug", "stand-in", "--out", out]);
    } finally {
      console.log = log;
    }
    const feed = JSON.parse(readFileSync(join(out, "feed.json"), "utf8")) as { parts: { audioUrl: string }[] };
    expect(feed.parts[0]!.audioUrl).toBe("/feed/part-1.wav");
    expect(existsSync(join(out, "part-1.wav"))).toBe(true);
  });
});

describe("keyframes", () => {
  it("takes each settled window, every pause and the end, and merges close times", () => {
    const el = (t0: number, t1: number) => ({ t0, t1 }) as never;
    const ks = keyframes({ durationSec: 20, pauses: [8], elements: [el(0, 5), el(1, 5), el(5, 8.2), el(8, 20)] });
    expect(ks).toEqual([
      { t: 4.65, label: "built" },
      { t: 7.98, label: "pause" },
      { t: 19.65, label: "built" },
    ]);
  });
});
