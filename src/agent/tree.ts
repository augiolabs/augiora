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

/** A longer glob matches nothing; tools refuse it with a message first. */
export const MAX_GLOB = 200;
/** Alternatives a glob's `{a,b}` groups may expand to. */
const MAX_ALTERNATIVES = 32;

/** Expands `{a,b}` groups (not nested) into plain globs; a `{` without its `}` stays a literal character. */
function expandBraces(glob: string): string[] {
  const open = glob.indexOf("{");
  const close = open < 0 ? -1 : glob.indexOf("}", open);
  if (close < 0) return [glob];
  const out: string[] = [];
  for (const alt of glob.slice(open + 1, close).split(","))
    for (const rest of expandBraces(glob.slice(close + 1))) {
      out.push(glob.slice(0, open) + alt + rest);
      if (out.length >= MAX_ALTERNATIVES) return out;
    }
  return out;
}

type GlobNode = { eps: number[]; edges: { test: (c: string) => boolean; to: number }[] };
const ANY = () => true;
const NOT_SLASH = (c: string) => c !== "/";
const SLASH = (c: string) => c === "/";

/** A glob as a small automaton: `*` and `**` loop on their own node instead of backtracking. */
function compileGlob(glob: string): { nodes: GlobNode[]; accept: number } {
  const nodes: GlobNode[] = [{ eps: [], edges: [] }];
  const add = () => nodes.push({ eps: [], edges: [] }) - 1;
  let cur = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    const next = add();
    if (c === "*" && glob[i + 1] === "*") {
      while (glob[i + 1] === "*") i++;
      if (glob[i + 1] === "/") {
        // "**/": no folders, or one or more whole folders.
        i++;
        const inside = add();
        nodes[cur]!.eps.push(next);
        nodes[cur]!.edges.push({ test: ANY, to: inside });
        nodes[inside]!.edges.push({ test: ANY, to: inside }, { test: SLASH, to: next });
      } else {
        nodes[cur]!.eps.push(next);
        nodes[cur]!.edges.push({ test: ANY, to: cur });
      }
    } else if (c === "*") {
      nodes[cur]!.eps.push(next);
      nodes[cur]!.edges.push({ test: NOT_SLASH, to: cur });
    } else if (c === "?") nodes[cur]!.edges.push({ test: NOT_SLASH, to: next });
    else nodes[cur]!.edges.push({ test: (x) => x === c, to: next });
    cur = next;
  }
  return { nodes, accept: cur };
}

function closure(nodes: GlobNode[], from: Iterable<number>): Set<number> {
  const seen = new Set(from);
  const stack = [...seen];
  while (stack.length) {
    for (const e of nodes[stack.pop()!]!.eps) {
      if (seen.has(e)) continue;
      seen.add(e);
      stack.push(e);
    }
  }
  return seen;
}

/** Runs the automaton over `s`, keeping the set of live nodes: linear in its length, whatever the glob. */
function accepts(g: { nodes: GlobNode[]; accept: number }, s: string): boolean {
  let live = closure(g.nodes, [0]);
  for (const ch of s) {
    const next = new Set<number>();
    for (const n of live) for (const e of g.nodes[n]!.edges) if (e.test(ch)) next.add(e.to);
    if (next.size === 0) return false;
    live = closure(g.nodes, next);
  }
  return live.has(g.accept);
}

/**
 * `**` spans folders, `*` and `?` stay inside one, `{a,b}` picks one. A glob without `/` matches the file name anywhere.
 * No regular expression: a glob can come from a model or a script, and backtracking on `*a*a*a…b` takes seconds.
 */
export function globMatcher(glob: string): (path: string) => boolean {
  if (glob.length > MAX_GLOB) return () => false;
  const globs = expandBraces(glob).map(compileGlob);
  const full = (p: string) => globs.some((g) => accepts(g, p));
  if (glob.includes("/")) return full;
  return (p) => full(p) || full(p.slice(p.lastIndexOf("/") + 1));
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

  private all?: string;

  /** Whether any file holds `snippet` (one line); for the check that code on screen is real. */
  contains(snippet: string): boolean {
    this.all ??= [...this.files.values()].join("\n");
    return this.all.includes(snippet);
  }

  /** A file's whole text, or null; for the sandbox, which reads whole files outside the model's context. */
  text(path: string): string | null {
    return this.files.has(path) ? this.files.get(path)! : null;
  }

  /** Paths matching `glob` (all when empty), sorted. */
  matching(glob = ""): string[] {
    if (!glob) return [...this.sorted];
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
