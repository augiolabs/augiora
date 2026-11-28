// `npm run codebase-source [-- --dir <augio folder>] [--check]`: writes <dir>/source.md from <dir>/excerpts.json. The tour lives
// outside this repo (default: $AUGIO_CONTENT_DIR/codebase-tour, else content/codebase-tour); the excerpts are lines of this repo.
// The augio about the codebase may only show real lines, so source.md (the one file its thread is checked against) is
// built here: the owner's prose plus verbatim runs of repo lines, each headed with its file and line numbers.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { contentBase } from "./thread-check";

export type Excerpt = { file: string; from: number; to: number };
export type Section = { id: string; title: string; prose: string; excerpts: Excerpt[] };
export type Manifest = { sections: Section[] };

/** What the generator needs from the repo: the commit, a file's text at that commit (null when HEAD has no such file), and its text now. */
export type Repo = { head(): string; headText(file: string): string | null; read(file: string): string };

const COMMIT_LINE = /^As of commit .*$/m;

/** The lines of a text, without the empty piece after a final newline. */
function linesOf(text: string): string[] {
  const l = text.split("\n");
  if (l.at(-1) === "") l.pop();
  return l;
}

/** source.md for a manifest: prose, then each excerpt's lines exactly as the file has them. */
export function renderSource(m: Manifest, repo: Repo): string {
  const out = [
    "# How augio works, in the code",
    "",
    `As of commit ${repo.head()}. Each excerpt is a verbatim run of lines from the file and line numbers in its heading.`,
    "",
  ];
  for (const s of m.sections) {
    out.push(`## ${s.id}. ${s.title}`, "", s.prose.trim(), "");
    for (const { file, from, to } of s.excerpts) {
      const all = linesOf(repo.read(file));
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > all.length) {
        throw new Error(`${file}:${from}-${to} is outside the file (${all.length} lines)`);
      }
      // The excerpted lines must be the same lines at the same numbers in HEAD, or "as of commit" would be untrue.
      const committed = repo.headText(file);
      if (
        committed === null ||
        linesOf(committed)
          .slice(from - 1, to)
          .join("\n") !== all.slice(from - 1, to).join("\n")
      ) {
        throw new Error(
          `${file}:${from}-${to} differs from HEAD (or HEAD has no such file); commit or restore it before excerpting`,
        );
      }
      // Four backticks, so a markdown file with its own fences still nests.
      out.push(
        `### ${file}:${from}-${to}`,
        "",
        "````" + (file.split(".").pop() ?? ""),
        ...all.slice(from - 1, to),
        "````",
        "",
      );
    }
  }
  return out.join("\n");
}

export function gitRepo(root: string): Repo {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return {
    head: () => git("rev-parse", "--short", "HEAD").trim(),
    headText: (file) => {
      try {
        return execFileSync("git", ["show", `HEAD:${file}`], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch {
        return null;
      }
    },
    read: (file) => readFileSync(join(root, file), "utf8"),
  };
}

export function main(root: string, argv: string[] = process.argv.slice(2), repo: Repo = gitRepo(root)): void {
  const i = argv.indexOf("--dir");
  const dir =
    i >= 0 && argv[i + 1]
      ? resolve(process.env.INIT_CWD ?? process.cwd(), argv[i + 1]!)
      : join(contentBase(root), "codebase-tour");
  const manifest = JSON.parse(readFileSync(join(dir, "excerpts.json"), "utf8")) as Manifest;
  const text = renderSource(manifest, repo);
  const target = join(dir, "source.md");
  if (argv.includes("--check")) {
    // A newer commit is not stale by itself: only the excerpted lines and the prose count.
    const same =
      existsSync(target) && readFileSync(target, "utf8").replace(COMMIT_LINE, "") === text.replace(COMMIT_LINE, "");
    console.log(same ? "source.md matches the repo" : "source.md is stale: run npm run codebase-source");
    if (!same) process.exitCode = 1;
    return;
  }
  writeFileSync(target, text);
  console.log(`wrote ${target} as of commit ${repo.head()}`);
}
