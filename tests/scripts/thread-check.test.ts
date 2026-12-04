import { execFileSync } from "node:child_process";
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
  exclamationLimitFrom,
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

  it("flags Hungarian and Spanish names the source does not have", () => {
    const hu = groundingProblems(
      [part("[a]Ezt Kovács írta, nem Ádám. Then Kovac wrote it.")],
      "A note that names neither person.",
    );
    expect(hu).toEqual([
      expect.stringContaining('"Kovács"'),
      expect.stringContaining('"Ádám"'),
      expect.stringContaining('"Kovac"'),
    ]);
    const es = groundingProblems([part("[a]Luego José escribió, no Ángel.")], "Nadie firmó la nota.");
    expect(es).toEqual([expect.stringContaining('"José"'), expect.stringContaining('"Ángel"')]);
  });

  it("accepts Hungarian and Spanish names the source does have", () => {
    expect(
      groundingProblems(
        [part("[a]Ezt Kovács írta, nem Ádám. Then Kovac wrote it.")],
        "Ezt Kovács írta, nem Ádám. Then Kovac wrote it.",
      ),
    ).toEqual([]);
    expect(groundingProblems([part("[a]Luego José escribió, no Ángel.")], "Luego José escribió, no Ángel.")).toEqual(
      [],
    );
  });

  it("does not treat an accented letter as a word boundary", () => {
    expect(groundingProblems([part("[a]Then Bor grew.")], "The boróka grew here.")).toEqual([
      expect.stringContaining('"Bor"'),
    ]);
    expect(groundingProblems([part("[a]Then Boróka grew.")], "The boróka grew here.")).toEqual([]);
  });

  it("flags an accented acronym the source does not have", () => {
    expect(groundingProblems([part("[a]Then MÁV runs it.")], "A train company.")).toEqual([
      expect.stringContaining('"MÁV"'),
    ]);
  });

  it("reads a name wrapped in Hungarian or Spanish quotes", () => {
    expect(groundingProblems([part("[a]Ezt „Kovács” írta.")], "no names")).toEqual([
      expect.stringContaining('"Kovács"'),
    ]);
    expect(groundingProblems([part("[a]Luego «José» firmó.")], "sin nombres")).toEqual([
      expect.stringContaining('"José"'),
    ]);
    expect(groundingProblems([part("[a]¿Habló Ángel?")], "sin nombres")).toEqual([expect.stringContaining('"Ángel"')]);
  });

  it("ends a sentence when a guillemet follows the period", () => {
    expect(groundingProblems([part("[a]Luego «José.» Here we go.")], "Luego José habló.")).toEqual([]);
  });

  // The ASCII letter scan used to stop at ó, so this token was read as the number word "five".
  it("does not treat an accent as the end of an English number word", () => {
    expect(groundingProblems([part("[a]Then fiveó remains.")], "no digits here")).toEqual([]);
  });

  it("does not read the word one as the digit 1", () => {
    expect(groundingProblems([part("[a]The one thing that catches people.")], "Permissions catch people.")).toEqual([]);
  });

  // One map, both ways: a digit on screen matches the spelled number, and a spelled number matches the digit.
  it.each([
    ["0", "zero"],
    ["13", "thirteen"],
    ["14", "fourteen"],
    ["16", "sixteen"],
    ["17", "seventeen"],
    ["18", "eighteen"],
    ["19", "nineteen"],
    ["40", "forty"],
    ["60", "sixty"],
    ["70", "seventy"],
    ["80", "eighty"],
    ["90", "ninety"],
    ["81", "eighty-one"],
    ["81", "eighty one"],
    ["45", "forty-five"],
    ["100", "hundred"],
    ["1000", "thousand"],
  ])("accepts %s when the source says %s, and the reverse", (digit, word) => {
    expect(groundingProblems([part(`[a]It takes ${digit} minutes.`)], `It takes ${word} minutes.`)).toEqual([]);
    expect(groundingProblems([part(`[a]It takes ${word} minutes.`)], `It takes ${digit} minutes.`)).toEqual([]);
  });

  it("accepts a label or caption whose digits the source spells", () => {
    const label = (t: string) => part("[a]The tour.", [{ at: "a", elements: [text(t)] }]);
    expect(groundingProblems([label("81")], "The tour takes eighty-one minutes.")).toEqual([]);
    expect(groundingProblems([label("81")], "The tour takes eighty one minutes.")).toEqual([]);
    expect(
      groundingProblems([part("[a]It takes {81|eighty-one} minutes.")], "The tour takes eighty-one minutes."),
    ).toEqual([]);
    expect(groundingProblems([label("About Forty")], "Pack 40 photos.")).toEqual([]);
    expect(groundingProblems([label("About Eighty-one")], "It takes 81 minutes.")).toEqual([]);
    // An en dash is the same hyphen.
    expect(groundingProblems([part("[a]It takes 81 minutes.")], "It takes eighty\u2013one minutes.")).toEqual([]);
    expect(groundingProblems([part("[a]It takes 5 minutes.")], "A five-minute tour.")).toEqual([]);
  });

  it("rejects spelled tens and compounds the source does not have", () => {
    const errors = groundingProblems([part("[a]Pack forty photos, leave sixty, about eighty-one.")], "Pack the bag.");
    expect(errors).toEqual([
      expect.stringContaining('"forty" (40)'),
      expect.stringContaining('"sixty" (60)'),
      expect.stringContaining('"eighty-one" (81)'),
    ]);
  });

  it("does not ground a compound as its parts, or neighbours that only sit together", () => {
    expect(groundingProblems([part("[a]It takes 80 minutes.")], "It takes eighty-one minutes.")).toEqual([
      expect.stringContaining("number 80 "),
    ]);
    expect(groundingProblems([part("[a]It takes 80 minutes.")], "It takes eighty one minutes.")).toEqual([
      expect.stringContaining("number 80 "),
    ]);
    expect(groundingProblems([part("[a]It takes 40 minutes.")], "It takes forty-five minutes.")).toEqual([
      expect.stringContaining("number 40 "),
    ]);
    // A unit at the end of a compound is not that unit: "ninety-nine" is not "nine".
    expect(groundingProblems([part("[a]It takes nine minutes.")], "It takes ninety-nine minutes.")).toEqual([
      expect.stringContaining('"nine" (9)'),
    ]);
    expect(groundingProblems([part("[a]It takes 9 minutes.")], "It takes ninety-nine minutes.")).toEqual([
      expect.stringContaining("number 9 "),
    ]);
    expect(groundingProblems([part("[a]It takes five minutes.")], "It takes forty-five minutes.")).toEqual([
      expect.stringContaining('"five" (5)'),
    ]);
    expect(groundingProblems([part("[a]It takes 45 minutes.")], "Pack forty, five of them spare.")).toEqual([
      expect.stringContaining("number 45 "),
    ]);
    expect(groundingProblems([part("[a]It takes 21 minutes.")], "It takes twenty one-off scripts.")).toEqual([
      expect.stringContaining("number 21 "),
    ]);
    expect(groundingProblems([part("[a]It takes 2 minutes.")], "It takes twenty minutes.")).toEqual([
      expect.stringContaining("number 2 "),
    ]);
    expect(groundingProblems([part("[a]It takes 8 minutes.")], "It takes eighteen minutes.")).toEqual([
      expect.stringContaining("number 8 "),
    ]);
    expect(groundingProblems([part("[a]It takes 200 minutes.")], "It takes two hundred minutes.")).toEqual([
      expect.stringContaining("number 200 "),
    ]);
    expect(groundingProblems([part("[a]It takes 100 minutes.")], "It takes two hundred minutes.")).toEqual([]);
    expect(groundingProblems([part("[a]It takes 2 minutes.")], "It takes two hundred minutes.")).toEqual([]);
    expect(groundingProblems([part("[a]It takes 81 minutes.")], "It takes eighty. One minute remains.")).toEqual([
      expect.stringContaining("number 81 "),
    ]);
    expect(groundingProblems([part("[a]It takes 81 minutes.")], "It takes eighty\none minutes.")).toEqual([]);
  });

  it("does not join a spelled number across grounding files", () => {
    const sources = [
      { file: "brief.md", text: "Bring eighty" },
      { file: "changed-since.md", text: "one extra map." },
    ];
    expect(groundingProblems([part("[a]Bring 81 maps.")], sources)).toEqual([expect.stringContaining("number 81 ")]);
    expect(groundingProblems([part("[a]Bring 80 maps.")], sources)).toEqual([]);
  });

  it("keeps a code line literal, so a spelled number does not stand in for its digits", () => {
    const code = {
      type: "code" as const,
      at: "s",
      x: 60,
      y: 600,
      w: 960,
      lines: ["echo 81"],
    };
    const withCode = part("[a]Run it.", [{ at: "a", elements: [code] }]);
    expect(groundingProblems([withCode], "echo eighty-one")).toEqual([expect.stringContaining('code line "echo 81"')]);
    expect(groundingProblems([withCode], "echo 81")).toEqual([]);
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

  it("finds a Hungarian sentence quoted from the source", () => {
    const line = "Működő különítmény áll fölé.";
    const rows = claimTable([part(`[a]${line}`)], `Bevezető.\n${line}`);
    expect(rows[0]).toMatchObject({ sentence: line, best: line, file: "source.md" });
  });

  it("finds a Spanish sentence whose accented words the ASCII pattern split apart", () => {
    const line = "El niño está aquí.";
    const rows = claimTable([part(`[a]${line}`)], line);
    expect(rows[0]).toMatchObject({ sentence: line, best: line, file: "source.md" });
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

  it("lets an augio raise the exclamation limit", () => {
    const narration = long(" It works! Really!");
    const source = `${SOURCE}\nIt works! Really!`;
    const blocked = checkThread([part(narration, scenes)], source, { parts: 1 });
    expect(blocked.errors.join("\n")).toMatch(/2 exclamation marks; at most 1/);
    const allowed = checkThread([part(narration, scenes)], source, { parts: 1, maxExclamations: 3 });
    expect(allowed.errors.filter((e) => /exclamation/.test(e))).toEqual([]);
    expect(allowed.errors).toEqual([]);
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

describe("buildThread exclamation limit", () => {
  it("refuses two exclamation marks until augio.json raises the limit", async () => {
    const { buildThread } = await import("../../scripts/build-thread");
    const { FakeTts } = await import("../../src/tts/fake");
    const root = mkdtempSync(join(tmpdir(), "agu-bang-build-"));
    const dir = join(root, "loud");
    mkdirSync(dir);
    const narration = "[a]It works! Really!";
    writeFileSync(
      join(dir, "thread.json"),
      JSON.stringify([{ title: "Go", narration, scenes: [{ at: "a", elements: [] }] }]),
    );
    const augio = {
      title: "Loud",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    };
    writeFileSync(join(dir, "augio.json"), JSON.stringify(augio));
    const out = join(root, "out");
    await expect(
      buildThread({ threadPath: join(dir, "thread.json"), outDir: out, tts: new FakeTts() }),
    ).rejects.toThrow(/2 exclamation marks/);
    writeFileSync(join(dir, "augio.json"), JSON.stringify({ ...augio, style: { maxExclamations: 2 } }));
    const feed = await buildThread({ threadPath: join(dir, "thread.json"), outDir: out, tts: new FakeTts() });
    expect(feed.parts[0]!.captions.map((c) => c.text).join(" ")).toBe("It works! Really!");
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

describe("exclamationLimitFrom", () => {
  const augio = {
    title: "Energetic",
    language: "en",
    voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
  };

  it("reads style.maxExclamations and reports a typo instead of keeping the house limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-bang-"));
    expect(exclamationLimitFrom(join(dir, "augio.json"))).toEqual({ errors: [] });
    writeFileSync(join(dir, "augio.json"), JSON.stringify({ ...augio, style: { maxExclamations: 3 } }));
    expect(exclamationLimitFrom(join(dir, "augio.json"))).toEqual({ maxExclamations: 3, errors: [] });
    writeFileSync(join(dir, "augio.json"), JSON.stringify({ ...augio, style: { maxExclamations: 2.5 } }));
    const bad = exclamationLimitFrom(join(dir, "augio.json"));
    expect(bad.maxExclamations).toBeUndefined();
    expect(bad.errors.join("\n")).toMatch(/augio\.json: style\.maxExclamations must be an integer from 0 to 32/);
    writeFileSync(join(dir, "augio.json"), "{");
    expect(exclamationLimitFrom(join(dir, "augio.json")).errors).toEqual(["augio.json is not valid JSON"]);
  });
});

describe("npm run thread:check", () => {
  const root = join(import.meta.dirname, "..", "..");
  const fixtures = join(root, "tests", "fixtures");

  /** The real npm script, against a fixture augio outside content/. */
  function run(slug: string): { status: number; output: string } {
    const env = { ...process.env, AUGIO_CONTENT_DIR: fixtures };
    try {
      const output = execFileSync("npm", ["run", "thread:check", "--", "--slug", slug], {
        cwd: root,
        encoding: "utf8",
        env,
      });
      return { status: 0, output };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      return { status: err.status ?? 1, output: `${err.stderr ?? ""}${err.stdout ?? ""}` };
    }
  }

  // The first source line is a short accented sentence. The second is unaccented padding so the part still
  // lasts 30-60 s; the only problem the command should report is the invented name.
  it("accepts a digit on screen when the source spells that number", () => {
    const { status, output } = run("number-grounding");
    expect(status).toBe(0);
    expect(output).toContain("OK: valid, 30-60 s per part, every number, term and code line is in the sources");
    expect(output).not.toContain("number 81");
    expect(output).not.toContain('"forty"');
    expect(output).not.toContain('"sixty"');
  });

  it("flags a spelled compound the source does not have", () => {
    const { status, output } = run("number-miss");
    expect(status).toBe(1);
    expect(output).toContain('part 1 narration: "ninety-nine" (99) is not in the source');
    expect(output).toMatch(/\n1 problems:\n/);
  });

  it.each([
    ["hu-grounding", "Kovács"],
    ["es-grounding", "José"],
  ])("flags an invented name in %s and matches the quoted source line", (slug, name) => {
    const quote = readFileSync(join(fixtures, slug, "source.md"), "utf8")
      .split("\n")[0]!
      .trim();
    const { status, output } = run(slug);
    expect(status).toBe(1);
    expect(output).toContain(`part 1 narration: "${name}" is not in the source`);
    expect(output).toContain(`1.00  ${quote}`);
    expect(output).toContain(`<- source.md: ${quote}`);
    expect(output).toMatch(/\n1 problems:\n/);
  });

  it("accepts two exclamation marks when augio.json sets style.maxExclamations", () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-bang-check-"));
    const slug = "energetic";
    const folder = join(dir, slug);
    mkdirSync(folder);
    const narration = `[a]You need Node.js 18 or newer and about 5 minutes. ${"Plan for 3-5 iterations. ".repeat(24)}[b]Then install it. It works! Really!`;
    writeFileSync(join(folder, "source.md"), `${SOURCE}\nIt works! Really!\n`);
    writeFileSync(
      join(folder, "thread.json"),
      JSON.stringify([
        {
          title: "Setup",
          narration,
          scenes: [
            { at: "a", elements: [] },
            { at: "b", elements: [] },
          ],
        },
      ]),
    );
    const augio = {
      title: "Energetic",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    };
    writeFileSync(join(folder, "augio.json"), JSON.stringify(augio));
    const env = { ...process.env, AUGIO_CONTENT_DIR: dir };
    const runHere = (): { status: number; output: string } => {
      try {
        const output = execFileSync("npm", ["run", "thread:check", "--", "--slug", slug], {
          cwd: root,
          encoding: "utf8",
          env,
        });
        return { status: 0, output };
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { status: err.status ?? 1, output: `${err.stderr ?? ""}${err.stdout ?? ""}` };
      }
    };
    const blocked = runHere();
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toMatch(/2 exclamation marks; at most 1 per part/);
    writeFileSync(join(folder, "augio.json"), JSON.stringify({ ...augio, style: { maxExclamations: 3 } }));
    const allowed = runHere();
    expect(allowed.status, allowed.output).toBe(0);
    expect(allowed.output).toContain("OK: valid");
    expect(allowed.output).not.toMatch(/exclamation/);
  }, 60_000);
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
