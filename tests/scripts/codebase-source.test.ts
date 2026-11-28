import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, renderSource, type Manifest, type Repo } from "../../scripts/codebase-source";

const FILES: Record<string, string> = {
  "a.ts": "one\n  two\nthree\nfour\n",
  "b.sql": "SELECT 1;\n",
};

const repo = (over: Partial<Repo> = {}): Repo => ({
  head: () => "abc1234",
  headText: (f) => FILES[f] ?? null,
  read: (f) => {
    const t = FILES[f];
    if (t === undefined) throw new Error(`no such file ${f}`);
    return t;
  },
  ...over,
});

const manifest = (excerpts: { file: string; from: number; to: number }[]): Manifest => ({
  sections: [{ id: "s1", title: "The shape", prose: "One Worker answers everything (a.ts:1).", excerpts }],
});

describe("renderSource", () => {
  it("copies the chosen lines byte for byte under a file:from-to heading, after the prose", () => {
    const out = renderSource(manifest([{ file: "a.ts", from: 2, to: 3 }]), repo());
    expect(out).toContain("One Worker answers everything (a.ts:1).\n\n### a.ts:2-3\n\n````ts\n  two\nthree\n````");
  });

  it("states the commit the lines come from", () => {
    expect(renderSource(manifest([{ file: "b.sql", from: 1, to: 1 }]), repo())).toContain("As of commit abc1234");
  });

  it("refuses a range outside the file", () => {
    for (const [from, to] of [
      [0, 2],
      [3, 2],
      [2, 5],
    ] as const) {
      expect(() => renderSource(manifest([{ file: "a.ts", from, to }]), repo())).toThrow(
        new RegExp(`a\\.ts:${from}-${to}`),
      );
    }
  });

  it("refuses lines that differ from HEAD, so the commit it names stays true", () => {
    const edited = repo({ headText: () => "changed\n  two\nthree\nfour\n" });
    expect(() => renderSource(manifest([{ file: "a.ts", from: 1, to: 1 }]), edited)).toThrow(
      /a\.ts:1-1 differs from HEAD/,
    );
  });

  it("accepts lines that match HEAD even when other lines of the file changed", () => {
    const edited = repo({ headText: () => "one\n  two\nthree\nCHANGED\n" });
    expect(renderSource(manifest([{ file: "a.ts", from: 1, to: 3 }]), edited)).toContain("### a.ts:1-3");
  });

  it("refuses a file that HEAD does not have", () => {
    expect(() => renderSource(manifest([{ file: "a.ts", from: 1, to: 1 }]), repo({ headText: () => null }))).toThrow(
      /a\.ts:1-1 differs from HEAD/,
    );
  });

  it("gives the same text every time", () => {
    const m = manifest([{ file: "a.ts", from: 1, to: 4 }]);
    expect(renderSource(m, repo())).toBe(renderSource(m, repo()));
  });
});

describe("main", () => {
  const saved = process.exitCode;
  afterEach(() => {
    process.exitCode = saved;
  });

  function root(): string {
    const dir = mkdtempSync(join(tmpdir(), "agu-tour-"));
    mkdirSync(join(dir, "content", "codebase-tour"), { recursive: true });
    writeFileSync(
      join(dir, "content", "codebase-tour", "excerpts.json"),
      JSON.stringify(manifest([{ file: "a.ts", from: 1, to: 2 }])),
    );
    return dir;
  }

  it("writes source.md, and --check passes only while it matches the repo", () => {
    const dir = root();
    const out = join(dir, "content", "codebase-tour", "source.md");
    main(dir, [], repo());
    expect(readFileSync(out, "utf8")).toContain("### a.ts:1-2");

    process.exitCode = undefined;
    main(dir, ["--check"], repo());
    expect(process.exitCode).toBeUndefined();

    // The file changed and was committed: the excerpt is stale.
    main(dir, ["--check"], repo({ read: () => "changed\nfile\n", headText: () => "changed\nfile\n" }));
    expect(process.exitCode).toBe(1);
    expect(readFileSync(out, "utf8")).toContain("one"); // --check never writes
  });

  it("refuses to run while an excerpted line is edited but not committed", () => {
    const dir = root();
    expect(() => main(dir, [], repo({ read: () => "edited\nfile\n" }))).toThrow(/differs from HEAD/);
  });

  it("--check does not call a new commit stale when the excerpted lines are unchanged", () => {
    const dir = root();
    main(dir, [], repo());
    process.exitCode = undefined;
    main(dir, ["--check"], repo({ head: () => "def5678" }));
    expect(process.exitCode).toBeUndefined();
  });
});
