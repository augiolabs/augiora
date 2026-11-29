# The follow-up agent is a hand-written, capped loop on Workflows

Date: 2026-10-31 · Status: accepted

A cheap model answers a question as an agent, not a single call, in our own loop (`src/agent/loop.ts`) with no agent
framework. Every model and tool call runs as a Workflow step (`worker/workflow.ts`), so a retried run resumes from cached
steps instead of paying again. The caps live in `src/agent/tools.ts`: 20 model calls, 1 web search, 5 sandbox
scripts and 20 greps. A run stops once reported spend passes `AGU_MAX_RUN_USD` (default $0.05). Decided in `docs/spec.md`
("Follow-ups", "Providers").

The model-call cap was 10 until 2026-11-19; the cheap model needed an 11th turn in about one run in four, at about
$0.001 a turn.

The cap went from 12 to 20 on 2026-11-29, when the agent started reading files by range (0007): finding and reading a
range takes more turns than reading one note whole. It is not yet measured on a live run; the spend cap stays the real
limit.

`review_draft` was removed the same day. In a live run on code questions the model found the answer within 11 tool
calls, then submitted 14 drafts, 9 of them valid, without ever reviewing, and hit the cap; in the other runs the
review never changed a draft. `finish` now takes the last draft that passed `submit_draft`, whose checks include that
every code line on screen appears in a file.

Later that day the PR preview showed two more ways a run ended with nothing. One run drew no element at all: its
drafts passed 11 times, it never called `finish`, and the cap discarded the last valid draft. Another read files for
all 20 turns and never drafted. So `submit_draft` rejects a scene that shows nothing, the third passing draft ends the
run, and a model with no passing draft is told when 5 turns are left. A run that hits the call cap or the spend cap
ends with its last passing draft. Without one it is refused.
