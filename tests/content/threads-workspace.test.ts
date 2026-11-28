import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");

/** True when `dir` is not this repo and not a folder inside it. */
function outsideRepo(dir: string): boolean {
  const repo = resolve(root);
  const abs = resolve(dir);
  return abs !== repo && !abs.startsWith(repo + sep);
}

// `npm test` is the command a creator runs. Spawn that script, rather than calling threadSlugs in this
// process, with AUGIO_CONTENT_DIR set to a folder outside the repo. The child suite must list and check
// that folder's augio; an in-process call would stay green if the script still read <root>/content.
it("npm test checks the augio in an AUGIO_CONTENT_DIR outside the repo", () => {
  const workspace = mkdtempSync(join(tmpdir(), "agu-outside-"));
  expect(outsideRepo(workspace)).toBe(true);
  cpSync(join(root, "content", "stand-in"), join(workspace, "outside-augio"), { recursive: true });

  const env: NodeJS.ProcessEnv = { ...process.env, AUGIO_CONTENT_DIR: workspace, NO_COLOR: "1" };
  for (const key of Object.keys(env)) if (key.startsWith("VITEST")) delete env[key];
  const child = spawnSync("npm", ["test", "--", "tests/content/threads.test.ts", "--reporter=verbose"], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  const out = `${child.stdout ?? ""}${child.stderr ?? ""}`;
  expect(child.status, out).toBe(0);
  expect(out).toContain("> vitest run tests/content/threads.test.ts --reporter=verbose");
  expect(out).toContain("content/outside-augio > passes validatePart");
  expect(out).toContain("finds the stand-in thread");
  expect(out).toContain("1 skipped");
  expect(out).not.toContain("content/stand-in");
  expect(out).not.toContain(`${workspace}/stand-in/`);
}, 60_000);
