import type { CodeLang } from "../scene/types";

/** A run of one code line in one role; the panel colours keywords, strings, numbers and comments from the theme. */
export type Token = { text: string; kind: "plain" | "keyword" | "string" | "number" | "comment" };

const words = (s: string) => new Set(s.split(" "));
const JS = words(
  "const let var function return if else for while do of in new await async export import from type interface class extends implements throw try catch finally switch case default break continue true false null undefined this typeof as readonly enum void yield delete instanceof satisfies",
);
const KEYWORDS: Record<CodeLang, Set<string>> = {
  ts: JS,
  js: JS,
  json: words("true false null"),
  sh: words("if then else elif fi for do done case esac function export local return in while until set"),
  sql: words(
    "SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE INDEX AND OR NOT NULL JOIN LEFT ON AS ORDER BY LIMIT GROUP UNIQUE PRIMARY KEY DEFAULT CHECK IN IS IGNORE DESC ASC INTEGER TEXT REAL",
  ),
  yaml: words("true false null on"),
  md: new Set(),
  text: new Set(),
};
const LINE_COMMENT: Partial<Record<CodeLang, string>> = { ts: "//", js: "//", sh: "#", yaml: "#", sql: "--" };
const BLOCK = new Set<CodeLang>(["ts", "js", "sql"]);

/** Splits each line into tokens; a block comment may run across lines. Unknown or plain languages give one plain token. */
export function tokenize(lines: string[], lang: CodeLang = "text"): Token[][] {
  const kw = KEYWORDS[lang];
  const lineComment = LINE_COMMENT[lang];
  let inBlock = false;
  return lines.map((line) => {
    if (lang === "text" || lang === "md") return [{ text: line, kind: "plain" }];
    const out: Token[] = [];
    const push = (text: string, kind: Token["kind"]) => {
      if (!text) return;
      const last = out.at(-1);
      if (last && last.kind === kind) last.text += text;
      else out.push({ text, kind });
    };
    let i = 0;
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf("*/", i);
        push(line.slice(i, end < 0 ? line.length : end + 2), "comment");
        if (end < 0) return out;
        inBlock = false;
        i = end + 2;
        continue;
      }
      const rest = line.slice(i);
      if (BLOCK.has(lang) && rest.startsWith("/*")) {
        inBlock = true;
        continue;
      }
      if (lineComment && rest.startsWith(lineComment)) {
        push(rest, "comment");
        break;
      }
      const c = line[i]!;
      if (c === '"' || c === "'" || c === "`") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1;
        push(line.slice(i, Math.min(j + 1, line.length)), "string");
        i = j + 1;
        continue;
      }
      const num = /^\d[\d_.]*(?:[eE][+-]?\d+)?/.exec(rest);
      if (num && !/[\w$]/.test(line[i - 1] ?? "")) {
        push(num[0], "number");
        i += num[0].length;
        continue;
      }
      const word = /^[A-Za-z_$][\w$]*/.exec(rest);
      if (word) {
        const w = word[0];
        push(w, kw.has(lang === "sql" ? w.toUpperCase() : w) ? "keyword" : "plain");
        i += w.length;
        continue;
      }
      push(c, "plain");
      i++;
    }
    return out;
  });
}
