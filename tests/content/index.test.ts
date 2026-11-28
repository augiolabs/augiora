import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contentIndexSource, docId, listCurated, readCurated } from "../../scripts/content-index";

const root = join(import.meta.dirname, "..", "..");

function vault(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "agu-content-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, "content", rel.split("/")[0]!), { recursive: true });
    writeFileSync(join(dir, "content", rel), text);
  }
  return dir;
}

describe("curated content", () => {
  it("names the post 'post' and every other .md by its filename", () => {
    expect(docId("source.md")).toBe("post");
    expect(docId("design-notes.md")).toBe("design-notes");
  });

  it("reads the post first, then extra background files by name, and ignores thread.json", () => {
    const dir = vault({ "a/source.md": "the post", "a/zeta.md": "z", "a/alpha-notes.md": "a", "a/thread.json": "[]" });
    expect(readCurated(dir, "a")).toEqual([
      { id: "post", text: "the post" },
      { id: "alpha-notes", text: "a" },
      { id: "zeta", text: "z" },
    ]);
  });

  it("rejects a folder without source.md, a post.md beside it, and unsafe file names", () => {
    expect(() => listCurated(join(vault({ "b/notes.md": "x" }), "content/b"))).toThrow(/source\.md/);
    expect(() => listCurated(join(vault({ "c/source.md": "x", "c/post.md": "y" }), "content/c"))).toThrow(/post/);
    expect(() => listCurated(join(vault({ "d/source.md": "x", "d/My Notes.md": "y" }), "content/d"))).toThrow(
      /My Notes/,
    );
  });

  it("generates a module listing every agu's docs", () => {
    const dir = vault({ "a/source.md": "p", "a/extra.md": "e", "b-2/source.md": "q" });
    const src = contentIndexSource(join(dir, "content"));
    expect(src).toContain('import a__post from "../content/a/source.md";');
    expect(src).toContain('import a__extra from "../content/a/extra.md";');
    expect(src).toContain('"b-2": [{ id: "post", text: b_2__post }]');
  });

  it("rejects two files whose names differ only by - vs _", () => {
    const dir = vault({ "e/source.md": "p", "e/my-notes.md": "a", "e/my_notes.md": "b" });
    expect(() => contentIndexSource(join(dir, "content"))).toThrow(/my-notes\.md and my_notes\.md/);
  });

  it("the committed worker/content.gen.ts is up to date (run npm run content)", () => {
    expect(readFileSync(join(root, "worker/content.gen.ts"), "utf8")).toBe(contentIndexSource(join(root, "content")));
  });
});
