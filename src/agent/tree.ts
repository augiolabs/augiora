/**
 * The read-only file tree a follow-up answers from: `notes/` (the creator's notes), `thread/` (the main parts) and
 * `knowledge/` (uploaded text). Pure and Worker-safe; the tools in `tools.ts` and the sandbox read through it.
 */

export type TreeFile = { path: string; text: string };

/** Paths per `list_files` call. */
export const MAX_LIST = 200;
/** Lines per `read_file` call. */
export const MAX_READ_LINES = 300;
/** Characters per `read_file` call, line numbers included. */
export const MAX_READ_CHARS = 20_000;
/** A longer line is cut, so one minified line cannot fill a turn. */
export const MAX_LINE = 500;

export type ListResult = { files: { path: string; lines: number }[]; total: number; truncated?: true };
export type ReadResult =
  | { path: string; from: number; to: number; lines_total: number; text: string; next_offset?: number }
  | { error: string };

const escapeRe = (s: string) => s.replace(/[.+^$()|[\]\\]/g, "\\$&");

/** `**` spans folders, `*` and `?` stay inside one, `{a,b}` picks one. A glob without `/` matches the file name anywhere. */
export function globMatcher(glob: string): (path: string) => boolean {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += `(?:${glob
          .slice(i + 1, end)
          .split(",")
          .map(escapeRe)
          .join("|")})`;
        i = end;
      }
    } else re += escapeRe(c);
  }
  const full = new RegExp(`^${re}$`);
  if (glob.includes("/")) return (p) => full.test(p);
  return (p) => full.test(p) || full.test(p.slice(p.lastIndexOf("/") + 1));
}

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

export class FileTree {
  private readonly files = new Map<string, string>();
  private readonly sorted: string[];

  constructor(entries: TreeFile[]) {
    for (const f of entries) this.files.set(f.path, f.text);
    this.sorted = [...this.files.keys()].sort();
  }

  /** Every path, sorted. */
  paths(): string[] {
    return [...this.sorted];
  }

  /** A file's whole text, or null; for the sandbox, which reads whole files outside the model's context. */
  text(path: string): string | null {
    return this.files.has(path) ? this.files.get(path)! : null;
  }

  /** Paths matching `glob` (all when empty), sorted, at most MAX_LIST. */
  matching(glob = ""): string[] {
    if (!glob) return this.paths();
    const ok = globMatcher(glob);
    return this.sorted.filter(ok);
  }

  list(glob = ""): ListResult {
    const all = this.matching(glob);
    const files = all.slice(0, MAX_LIST).map((path) => ({ path, lines: linesOf(this.files.get(path)!).length }));
    return all.length > MAX_LIST ? { files, total: all.length, truncated: true } : { files, total: all.length };
  }

  /** Numbered lines from `offset` (1-based), at most `limit` lines and MAX_READ_CHARS characters. */
  read(path: string, offset = 1, limit = MAX_READ_LINES): ReadResult {
    if (!this.files.has(path)) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const same = this.sorted.filter((p) => p.slice(p.lastIndexOf("/") + 1) === name).slice(0, 5);
      return {
        error: same.length
          ? `no file ${JSON.stringify(path)}; files with that name: ${same.join(", ")}`
          : `no file ${JSON.stringify(path)}; use list_files to see the paths`,
      };
    }
    const lines = linesOf(this.files.get(path)!);
    const from = Math.max(1, Math.floor(offset));
    if (from > lines.length) return { error: `offset ${from} is past the end (${lines.length} lines)` };
    const last = Math.min(lines.length, from - 1 + Math.max(1, Math.min(MAX_READ_LINES, Math.floor(limit))));
    const out: string[] = [];
    let chars = 0;
    let to = from - 1;
    for (let n = from; n <= last; n++) {
      const raw = lines[n - 1]!;
      const line = `${String(n).padStart(5)}\t${raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}…[cut]` : raw}`;
      if (out.length > 0 && chars + 1 + line.length > MAX_READ_CHARS) break;
      out.push(line);
      chars += line.length + 1;
      to = n;
    }
    const r = { path, from, to, lines_total: lines.length, text: out.join("\n") };
    return to < lines.length ? { ...r, next_offset: to + 1 } : r;
  }
}
