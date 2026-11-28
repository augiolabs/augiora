# The follow-up agent is a hand-written, capped loop on Workflows

Date: 2026-10-31 · Status: accepted

A cheap model answers a question as an agent, not a single call, in our own loop (`src/agent/loop.ts`) with no agent
framework. Every model and tool call runs as a Workflow step (`worker/workflow.ts`), so a retried run resumes from cached
steps instead of paying again. The caps live in `src/agent/tools.ts`: 12 model calls, 1 web search and 5 sandbox
scripts. A question is refused once reported spend passes `AGU_MAX_RUN_USD` (default $0.05). Decided in `docs/spec.md`
("Follow-ups", "Providers").

The model-call cap was 10 until 2026-11-19; the cheap model needed an 11th turn in about one run in four, at about
$0.001 a turn.
