import { describe, expect, it } from "vitest";
import { MAX_GREP_MATCHES, grepFiles, runScript } from "../../src/agent/sandbox";
import { FileTree } from "../../src/agent/tree";

const tree = new FileTree([
  { path: "notes/a.md", text: "Alpha line\nbeta line\nGamma" },
  { path: "knowledge/src/x.ts", text: "export const ALPHA = 1;\nconst beta = 2;\n" },
]);

describe("runScript with files", () => {
  it("lists and reads the tree, read-only", async () => {
    const r = await runScript(
      `[files.list("*.md").join(","), files.read("notes/a.md").split("\\n").length, files.read("nope"), Object.isFrozen(files)]`,
      tree,
    );
    expect(r).toEqual({ ok: true, value: ["notes/a.md", 3, null, true] });
  });

  it("has no files object without a tree", async () => {
    expect(await runScript("typeof files")).toEqual({ ok: true, value: "undefined" });
  });
});

describe("grepFiles", () => {
  it("finds lines by regular expression with path and line number", async () => {
    expect(await grepFiles(tree, "beta", {})).toEqual({
      matches: [
        { path: "knowledge/src/x.ts", line: 2, text: "const beta = 2;" },
        { path: "notes/a.md", line: 2, text: "beta line" },
      ],
      files_searched: 2,
    });
  });

  it("filters by glob and ignores case on request", async () => {
    const r = await grepFiles(tree, "alpha", { glob: "notes/**", ignoreCase: true });
    expect(r).toEqual({ matches: [{ path: "notes/a.md", line: 1, text: "Alpha line" }], files_searched: 1 });
  });

  it("stops at MAX_GREP_MATCHES and says so", async () => {
    const many = new FileTree([{ path: "k.txt", text: Array.from({ length: 80 }, () => "hit").join("\n") }]);
    const r = await grepFiles(many, "hit", {});
    if ("error" in r) throw new Error(r.error);
    expect(r.matches).toHaveLength(MAX_GREP_MATCHES);
    expect(r.truncated).toBe(true);
  });

  it("reports an invalid pattern as an error", async () => {
    expect(await grepFiles(tree, "(", {})).toEqual({ error: expect.stringMatching(/not a valid regular expression/) });
  });

  it("keeps the matches found before a runaway pattern is stopped", async () => {
    const slow = new FileTree([
      { path: "a.txt", text: "ab" },
      { path: "b.txt", text: "a".repeat(40) },
    ]);
    const r = await grepFiles(slow, "(a|a)*b", {});
    if ("error" in r) throw new Error(r.error);
    expect(r.matches).toEqual([{ path: "a.txt", line: 1, text: "ab" }]);
    expect(r.stopped).toMatch(/budget/);
  }, 30000);
});

describe("runScript", () => {
  it("returns a layout as JSON", async () => {
    const r = await runScript(
      `const n=['a','b','c']; JSON.stringify(n.map((id,i)=>({id,x:100+i*140,y:200,w:120,h:60})))`,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.parse(r.value as string)[2]).toEqual({ id: "c", x: 380, y: 200, w: 120, h: 60 });
  });

  it("interrupts an infinite loop", async () => {
    const r = await runScript("while(true){}");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/interrupted/);
  }, 30000);

  it("fails on a large allocation", async () => {
    const r = await runScript("let a=[];while(true)a.push(new Array(100000).fill(1))");
    expect(r.ok).toBe(false);
  }, 30000);

  it("has no network, process or require", async () => {
    const r = await runScript(
      "[typeof fetch, typeof XMLHttpRequest, typeof process, typeof require, typeof WebSocket].join(',')",
    );
    expect(r).toEqual({ ok: true, value: "undefined,undefined,undefined,undefined,undefined" });
  });

  it("returns thrown errors as text", async () => {
    const r = await runScript("throw new Error('boom')");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("boom");
  });

  it("reports syntax errors as text", async () => {
    const r = await runScript("let let let");
    expect(r.ok).toBe(false);
  });
});
