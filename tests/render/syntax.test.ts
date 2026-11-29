import { describe, expect, it } from "vitest";
import { tokenize } from "../../src/render/syntax";

describe("tokenize", () => {
  it("finds keywords, strings, numbers and comments in TypeScript, and keeps the text intact", () => {
    const [line] = tokenize(['const x = "a" + 42; // note'], "ts");
    expect(line).toEqual([
      { text: "const", kind: "keyword" },
      { text: " x = ", kind: "plain" },
      { text: '"a"', kind: "string" },
      { text: " + ", kind: "plain" },
      { text: "42", kind: "number" },
      { text: "; ", kind: "plain" },
      { text: "// note", kind: "comment" },
    ]);
    expect(line!.map((t) => t.text).join("")).toBe('const x = "a" + 42; // note');
  });

  it("carries a block comment across lines and reads SQL keywords in any case", () => {
    expect(tokenize(["a /* b", "c */ d"], "ts")).toEqual([
      [
        { text: "a ", kind: "plain" },
        { text: "/* b", kind: "comment" },
      ],
      [
        { text: "c */", kind: "comment" },
        { text: " d", kind: "plain" },
      ],
    ]);
    expect(tokenize(["select n from parts"], "sql")[0]![0]).toEqual({ text: "select", kind: "keyword" });
  });

  it("leaves plain text and markdown as they are, and does not read a digit inside a name as a number", () => {
    expect(tokenize(["# Hello 2"], "md")).toEqual([[{ text: "# Hello 2", kind: "plain" }]]);
    expect(tokenize(["part2"], "ts")).toEqual([[{ text: "part2", kind: "plain" }]]);
  });
});
