#!/usr/bin/env node
// PostToolUse hook: lint the file Claude just edited. Exit code 2 hands oxlint's report back to Claude.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const file = JSON.parse(input).tool_input?.file_path ?? "";
const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const rel = relative(root, file);
const oxlint = join(root, "node_modules/.bin/oxlint");
// Before `npm ci` there is nothing to run, and an edit must not be blocked for it.
if (!/\.(ts|mts|js|mjs)$/.test(file) || rel.startsWith("..") || !existsSync(oxlint)) process.exit(0);

try {
  execFileSync(oxlint, [rel], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
} catch (e) {
  process.stderr.write(`${e.stdout ?? ""}${e.stderr ?? ""}`);
  process.exit(2);
}
