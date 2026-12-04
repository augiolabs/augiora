import { describe, expect, it } from "vitest";
import {
  FileTree,
  MAX_GLOB,
  MAX_LIST,
  MAX_LINE,
  MAX_READ_CHARS,
  MAX_READ_LINES,
  globMatcher,
} from "../../src/agent/tree";

const tree = new FileTree([
  { path: "notes/source.md", text: "# Post\n\nFirst line.\nSecond line.\n" },
  { path: "thread/part-1.md", text: "# Part 1\n" },
  { path: "knowledge/src/agent/loop.ts", text: "export function runAgent() {}\n" },
  { path: "knowledge/src/agent/tools.ts", text: "a\nb\nc" },
  { path: "knowledge/README.md", text: "readme" },
]);

describe("globMatcher", () => {
  it("matches ** across folders, * inside one, ? one character and {a,b} alternatives", () => {
    expect(globMatcher("knowledge/**/*.ts")("knowledge/src/agent/loop.ts")).toBe(true);
    expect(globMatcher("knowledge/*.ts")("knowledge/src/agent/loop.ts")).toBe(false);
    expect(globMatcher("thread/part-?.md")("thread/part-1.md")).toBe(true);
    expect(globMatcher("**/*.{md,ts}")("notes/source.md")).toBe(true);
    expect(globMatcher("**")("a/b/c")).toBe(true);
  });

  it("matches a glob without a slash against the file name in any folder", () => {
    expect(globMatcher("*.ts")("knowledge/src/agent/loop.ts")).toBe(true);
    expect(globMatcher("README.md")("knowledge/README.md")).toBe(true);
    expect(globMatcher("*.ts")("notes/source.md")).toBe(false);
  });

  it("expands braces that hold wildcards", () => {
    expect(globMatcher("**/{*.ts,*.md}")("knowledge/src/loop.ts")).toBe(true);
    expect(globMatcher("**/{*.ts,*.md}")("notes/source.md")).toBe(true);
    expect(globMatcher("**/{*.ts,*.md}")("a/b.json")).toBe(false);
  });

  it("answers hostile globs in linear time, never by backtracking", () => {
    const t0 = performance.now();
    expect(globMatcher("*a".repeat(8) + "b")("a".repeat(300))).toBe(false);
    expect(globMatcher("**/".repeat(40) + "zz")(Array.from({ length: 30 }, (_, i) => `d${i}`).join("/"))).toBe(false);
    expect(globMatcher("**a".repeat(60) + "b")("a".repeat(300))).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("matches nothing with a glob longer than MAX_GLOB", () => {
    expect(globMatcher("*".repeat(MAX_GLOB + 1))("a")).toBe(false);
  });

  it("treats regex characters in a glob literally", () => {
    expect(globMatcher("a+b.(md)")("a+b.(md)")).toBe(true);
    expect(globMatcher("a+b.(md)")("aab.md")).toBe(false);
  });
});

describe("FileTree.list", () => {
  it("lists sorted paths with line counts, filtered by a glob", () => {
    expect(tree.list("knowledge/**")).toEqual({
      files: [
        { path: "knowledge/README.md", lines: 1 },
        { path: "knowledge/src/agent/loop.ts", lines: 1 },
        { path: "knowledge/src/agent/tools.ts", lines: 3 },
      ],
      total: 3,
    });
    expect(tree.list().total).toBe(5);
  });

  it("caps the list and says how many matched", () => {
    const many = new FileTree(
      Array.from({ length: MAX_LIST + 5 }, (_, i) => ({ path: `k/f${String(i).padStart(4, "0")}.ts`, text: "" })),
    );
    const r = many.list("k/*");
    expect(r.files).toHaveLength(MAX_LIST);
    expect(r.total).toBe(MAX_LIST + 5);
    expect(r.truncated).toBe(true);
  });
});

describe("FileTree.read", () => {
  it("returns numbered lines from an offset, with the total and where to go next", () => {
    const r = tree.read("notes/source.md", 3, 1);
    expect(r).toEqual({
      path: "notes/source.md",
      from: 3,
      to: 3,
      lines_total: 4,
      text: "    3\tFirst line.",
      next_offset: 4,
    });
  });

  it("reads from the start by default and omits next_offset at the end", () => {
    const r = tree.read("knowledge/src/agent/tools.ts");
    expect(r).toEqual({
      path: "knowledge/src/agent/tools.ts",
      from: 1,
      to: 3,
      lines_total: 3,
      text: "    1\ta\n    2\tb\n    3\tc",
    });
  });

  it("caps a read at MAX_READ_LINES lines, cuts long lines and stops at MAX_READ_CHARS", () => {
    const long = new FileTree([
      { path: "big.txt", text: Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join("\n") },
      { path: "wide.txt", text: "x".repeat(MAX_LINE + 50) },
      { path: "dense.txt", text: Array.from({ length: 299 }, () => "y".repeat(MAX_LINE)).join("\n") },
    ]);
    const big = long.read("big.txt", 1, 5000);
    if ("error" in big) throw new Error(big.error);
    expect(big.to).toBe(MAX_READ_LINES);
    expect(big.next_offset).toBe(MAX_READ_LINES + 1);
    const wide = long.read("wide.txt");
    if ("error" in wide) throw new Error(wide.error);
    expect(wide.text.length).toBeLessThan(MAX_LINE + 40);
    expect(wide.text).toMatch(/\[cut\]$/);
    const dense = long.read("dense.txt");
    if ("error" in dense) throw new Error(dense.error);
    expect(dense.text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(dense.next_offset).toBe(dense.to + 1);
  });

  it("names similar paths when a path is unknown, and rejects an offset past the end", () => {
    expect(tree.read("loop.ts")).toEqual({
      error: 'no file "loop.ts"; files with that name: knowledge/src/agent/loop.ts',
    });
    expect(tree.read("nothing.md")).toEqual({ error: 'no file "nothing.md"; use list_files to see the paths' });
    expect(tree.read("notes/source.md", 9)).toEqual({ error: "offset 9 is past the end (4 lines)" });
  });

  it("does not treat inherited object keys as files", () => {
    expect("error" in tree.read("constructor")).toBe(true);
    expect("error" in tree.read("__proto__")).toBe(true);
  });
});
