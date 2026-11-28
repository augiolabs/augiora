#!/usr/bin/env node
// Claude Code Stop hook (ledger q50): when this branch or the working tree changes deploy-relevant files but not
// docs/deploying.md, block the stop once and ask Claude to update the doc or say why not. The second stop goes
// through (stop_hook_active), so it never loops.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const input = JSON.parse(
  await new Promise((r) => {
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => r(s || "{}"));
  }),
);
if (input.stop_hook_active) process.exit(0);
const cwd = input.cwd || process.cwd();

const git = (...a) => {
  try {
    return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};
const base = git("merge-base", "HEAD", "origin/main").trim() || git("merge-base", "HEAD", "main").trim();
const changed = new Set(
  [git("diff", "--name-only", base || "HEAD"), git("ls-files", "--others", "--exclude-standard")]
    .join("\n")
    .split("\n")
    .filter(Boolean),
);
const DEPLOY = [/^wrangler\.jsonc$/, /^\.github\/workflows\//, /^migrations\//, /^worker\/env\.ts$/];
const hits = [...changed].filter((f) => DEPLOY.some((re) => re.test(f)));
// package.json counts only when its "scripts" changed.
if (changed.has("package.json")) {
  const scripts = (text) => {
    try {
      return JSON.stringify(JSON.parse(text).scripts ?? {});
    } catch {
      return "";
    }
  };
  const before = git("show", `${base || "HEAD"}:package.json`);
  const now = readFileSync(join(cwd, "package.json"), "utf8");
  if (scripts(before) !== scripts(now)) hits.push("package.json scripts");
}
if (hits.length === 0 || changed.has("docs/deploying.md")) process.exit(0);

process.stdout.write(
  JSON.stringify({
    decision: "block",
    reason: `Deploy-relevant files changed (${hits.join(", ")}) but docs/deploying.md did not. Update docs/deploying.md, or say in one line why it needs no change.`,
  }),
);
