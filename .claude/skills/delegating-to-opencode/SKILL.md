---
name: delegating-to-opencode
description: Use when handing a programming, refactor, test-writing, boilerplate, codebase-search or review task to a cheaper non-Claude model (GLM, DeepSeek, Kimi, Qwen, MiniMax) through opencode and the OpenCode Go subscription, or when the user says "delegate to opencode", "let GLM/DeepSeek do it", or wants to save Claude quota on mechanical work.
---

# Delegating tasks to opencode agents

opencode v2 runs headless (`opencode run`) with OpenCode Go models. Claude stays the planner and reviewer. The opencode
agent is a worker: it gets one written brief, works in its own git worktree, and reports back. Claude checks the
work before anything reaches the main tree.

**Core rule: brief in, diff out, Claude verifies.** Go models are cheaper and weaker. Never merge their output
without reading the diff and running the checks yourself.

## Setup check (once per session)

```bash
opencode --version                 # expect v2.x
opencode auth list                 # expect "OpenCode Console ... stored"
opencode models | grep -E '^opencode-go/|-free$'   # real model IDs (Go + free); docs and this file go stale
```

The free `opencode/*-free` models need no credential, so a smoke test or a trivial read-only task can skip the auth
check. For anything else, if there is no OpenCode Console credential, sign in with the device flow, which needs no
API key:

1. Run `opencode auth login opencode --method device` with Bash `run_in_background: true`. The plain command and
   `opencode auth login opencode-go` fail outside an interactive terminal.
2. Read its output for the `https://opencode.ai/console/device?user_code=...` link and give it to the user. The
   user clicks Approve; approving a sign-in is the user's step.
3. The background command exits 0 with "Connected to OpenCode Console".

Never ask for an API key in chat, and never read `auth.json` or run `auth export`.

**Only use `opencode-go/*` models.** The same sign-in also lists non-free `opencode/*` models, such as Claude, GPT
and Gemini. Those are pay-per-use Zen credit, not the Go subscription.

## Picking a model

Check IDs with `opencode models | grep opencode-go/` and use the closest match. Add `#high` or `#max` to raise reasoning
effort where the model supports it.

| Task | Model (Go) | Why |
|---|---|---|
| Multi-file feature, refactor, tricky bug | `glm-5.3` (fallback `kimi-k3`) | Most-cited quality pick; long context |
| Well-specified single-file change, tests from a spec | `deepseek-v4-pro` or `minimax-m3` | Good value for daily implementation |
| Boilerplate, renames, codebase search, summaries | `deepseek-v4.1-flash` or `glm-5.3-flash` | Fast and cheap. Avoid them for multi-file refactors |
| Second-opinion review of a diff | a different family from the one that wrote it | Catches the author's blind spots |

Free `opencode/*-free` models may route to third parties; do not send them private code you would not share.
Some free models return `provider.no-route` at times; pick another. Treat GLM quality as dropping past ~120k context: keep the work small.

## Brief contract

Write the brief to a file in the scratchpad. A brief has these sections, in this order:

```markdown
# <one-line task title>
## Goal
What must be true when done, in 1-3 sentences.
## Context
Exact file paths to read first, relevant types or functions, and the repo conventions that apply (point to CLAUDE.md).
For a `wt` task that runs node tooling, add: "This worktree has no node_modules. First run
`ln -s <main repo>/node_modules node_modules`. Do not run npm install."
## Constraints
Files it may touch; files it must not touch. "Do not commit." No new dependencies unless named.
## Done when
Exact commands that must pass, e.g. `npx vitest run tests/foo.test.ts`, `npx tsc --noEmit -p tsconfig.json`.
For a read-only task: "No checks. The answer is the Report."
## Report
"End with: CHANGED=<files> CHECKS=<command: pass|fail per line> NOTES=<anything unsure>"
```

A brief carries everything the worker needs. The worker cannot see this conversation, so name the actual files
and commands.

## Running it

```bash
bash .claude/skills/delegating-to-opencode/scripts/oc-delegate.sh <model> <brief.md> wt     # edits: isolated worktree
bash .claude/skills/delegating-to-opencode/scripts/oc-delegate.sh <model> <brief.md> here   # read-only: edit + shell denied
```

The script runs `opencode run --format json --auto --archived`. `wt` mode adds `--worktree`. `here` mode starts a
private server with a permissions override that removes the edit, write and shell tools, so the worker only has
read, grep, glob and web tools. It prints the
session id, tool counts, tokens, error events, the final report and the worktree's `git status`. Run it with
Bash `run_in_background: true` when the task takes more than a minute or when several briefs run in parallel. Each
`wt` run gets its own worktree, so parallel workers do not collide.

- **Follow-up in the same session:** `opencode run -s <session> -m <model> --auto "<correction>"`, run from the
  worktree directory.
- **Model error** (`provider.no-route`, rate limit, quota): retry once with the fallback model in the table. Go limits
  are 20% of the monthly allowance per 5 hours and 50% per week.

## Verifying and landing

1. Read the full diff: `git -C <worktree> diff` plus any untracked files.
2. Run the brief's Done-when commands yourself, in the worktree. Never trust the worker's CHECKS line on its own.
3. If something is wrong, either send a follow-up in the same session or fix it yourself when the fix is small.
4. Land the change: `git -C <worktree> diff > <scratchpad>/oc.patch`, then `git apply <scratchpad>/oc.patch` in the main tree (copy any
   untracked files across too). You can also commit in the worktree and cherry-pick.
5. Remove the worktree: `git worktree remove --force <worktree> && git worktree prune`.

## When not to delegate

- The task needs this conversation's context, judgment calls, or talking with the user. Claude does those.
- The task touches secrets, auth, payments, migrations on live data, or `wrangler` deploys.
- Writing the brief would take longer than doing the change.

## Common mistakes

| Mistake | Fix |
|---|---|
| `here` mode for an edit task | Use `wt`. In `here` mode the worker has no edit or shell tools and will fail |
| Expecting `timeout` to cap a run | macOS has no `timeout`; use Bash `run_in_background` and check back |
| Vague brief ("improve X") | Give exact files, exact commands, and a Report line |
| Merging because the report says pass | Rerun the checks in the worktree |
| Leaving worktrees behind | `git worktree list`; remove each one after landing |
| Hard-coding a model ID that has since changed | Run `opencode models \| grep opencode-go/` first |
