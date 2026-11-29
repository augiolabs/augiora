import type { AuthoredPart } from "../scene/types";
import { SYSTEM_PROMPT, FIXED_REFUSAL } from "./prompt";
import {
  MAX_CALLS_PER_TURN,
  MAX_MODEL_CALLS,
  MAX_PASSING_DRAFTS,
  TOOLS,
  applyEffect,
  auditInput,
  executeTool,
  type ToolState,
} from "./tools";
import { FileTree } from "./tree";
import type { ClipLibrary } from "../scene/clip";
import type { AgentDeps, AgentEvent, AgentInput, AgentResult, Message, RunUsage } from "./types";

export { SYSTEM_PROMPT } from "./prompt";
export { MAX_MODEL_CALLS, MAX_SEARCHES, MAX_SCRIPTS, MAX_GREPS } from "./tools";

/** Wraps untrusted text in a delimiter it cannot close: angle brackets are JSON-escaped. */
export function dataBlock(label: string, value: unknown): string {
  const json = (JSON.stringify(value) ?? "null").replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<<<DATA ${label}>>>\n${json}\n<<<END DATA>>>`;
}

const runDirect: NonNullable<AgentDeps["stepRunner"]> = (_name, fn) => fn();

/** The feed's follow-up recordings as validation reads a clip library (sizes, kind, marks, web credit). */
function clipLibrary(clips: AgentInput["clips"] = {}): ClipLibrary {
  return Object.fromEntries(
    Object.entries(clips).map(([name, c]) => [
      name,
      {
        name,
        kind: c.kind ?? "other",
        width: c.width,
        height: c.height,
        duration: c.duration,
        fps: 30,
        mp4: c.mp4,
        poster: c.poster,
        ...(c.events ? { events: c.events } : {}),
        ...(c.url ? { web: { url: c.url, site: "", recorded: "", urlBar: 0, viewport: "" } } : {}),
      },
    ]),
  );
}
const READS_TREE = new Set(["list_files", "read_file", "grep", "run_script", "submit_draft"]);

export async function runAgent(input: AgentInput, deps: AgentDeps): Promise<AgentResult> {
  const step = deps.stepRunner ?? runDirect;
  const state: ToolState = {
    tree: new FileTree(input.files),
    photos: input.photos ?? {},
    clips: clipLibrary(input.clips),
    draftOk: false,
    passed: 0,
    searchUsed: false,
    searched: false,
    searchUrls: [],
    scripts: 0,
    greps: 0,
  };
  const usage: RunUsage = { calls: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
  const events: AgentEvent[] = [];
  const done = (r: { kind: "part"; part: AuthoredPart } | { kind: "refusal"; message: string }): AgentResult => {
    const u = { ...usage };
    if (u.cost === undefined) delete u.cost;
    return { ...r, usage: u, events };
  };
  // Out of turns or over the spend cap: a draft that passed is still an answer; without one the run refuses.
  const lastDraft = () =>
    state.draft && state.draftOk
      ? done({ kind: "part", part: state.draft })
      : done({ kind: "refusal", message: FIXED_REFUSAL });

  // The knowledge bundle joins the tree inside the first tool step that reads it (never as a step result).
  let knowledgeLoaded = !input.knowledge;
  const ensureTree = async (tool: string) => {
    if (knowledgeLoaded || !READS_TREE.has(tool)) return;
    state.tree = new FileTree([...input.files, ...(await input.knowledge!.load())]);
    knowledgeLoaded = true;
  };

  // Notes and thread paths are listed; knowledge/ can hold thousands, so only its count is (list_files finds them).
  const paths = input.files.map((f) => f.path).sort();
  const knowledge = (input.knowledge?.count ?? 0) + paths.filter((p) => p.startsWith("knowledge/")).length;
  const reader = input.reader && (input.reader.position || input.reader.earlier?.length) ? input.reader : undefined;
  const messages: Message[] = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `${dataBlock("question", {
        question: input.question,
        files: paths.filter((p) => !p.startsWith("knowledge/")),
        ...(knowledge ? { knowledge_files: knowledge } : {}),
        ...(input.photos && Object.keys(input.photos).length
          ? {
              photos: Object.entries(input.photos).map(([name, p]) => ({
                name,
                description: p.description,
                width: p.width,
                height: p.height,
              })),
            }
          : {}),
        ...(input.clips && Object.keys(input.clips).length
          ? {
              clips: Object.entries(input.clips).map(([name, c]) => ({
                name,
                kind: c.kind ?? "other",
                seconds: Math.round(c.duration * 10) / 10,
                ...(c.description ? { description: c.description } : {}),
                timeline: `clips/${name}.md`,
              })),
            }
          : {}),
      })}${reader ? `\n\n${dataBlock("reader", reader)}` : ""}`,
    },
  ];

  for (let n = 1; n <= MAX_MODEL_CALLS; n++) {
    // The model cannot count its turns; without this it may read until the last one and leave with nothing.
    if (n === MAX_MODEL_CALLS - 4 && !state.draftOk)
      messages.push({
        role: "user",
        content: "5 turns left. Submit a draft now, or call refuse if the files and one search cannot answer.",
      });
    const res = await step(`model-${n}`, () => deps.model.chat(messages, TOOLS));
    usage.calls++;
    usage.promptTokens += res.usage.promptTokens;
    usage.completionTokens += res.usage.completionTokens;
    usage.cost = usage.cost !== undefined && res.usage.cost !== undefined ? usage.cost + res.usage.cost : undefined;
    if (deps.maxCostUsd !== undefined && (usage.cost === undefined || usage.cost > deps.maxCostUsd)) {
      return lastDraft();
    }

    const calls = res.toolCalls ?? [];
    messages.push({ role: "assistant", content: res.text ?? null, ...(calls.length ? { toolCalls: calls } : {}) });
    if (calls.length === 0) {
      messages.push({
        role: "user",
        content: "Use the tools. Submit a draft, review it and call finish, or call refuse.",
      });
      continue;
    }
    for (const [i, c] of calls.entries()) {
      events.push({ tool: c.name, input: auditInput(c) });
      const label = TOOLS.some((t) => t.name === c.name) ? c.name : "unknown_tool";
      if (i >= MAX_CALLS_PER_TURN) {
        const error = `at most ${MAX_CALLS_PER_TURN} tool calls per turn; this one was not run`;
        messages.push({ role: "tool", toolCallId: c.id, content: dataBlock(label, { error }) });
        continue;
      }
      const out = await step(`tool-${n}-${i}`, async () => {
        await ensureTree(c.name);
        return executeTool(c, state, deps.search);
      });
      applyEffect(state, out.effect);
      messages.push({ role: "tool", toolCallId: c.id, content: dataBlock(label, out.output) });
      if (out.effect?.kind === "done" && state.draft) return done({ kind: "part", part: state.draft });
      if (out.effect?.kind === "draft" && state.passed >= MAX_PASSING_DRAFTS) return lastDraft();
      if (out.effect?.kind === "refuse") return done({ kind: "refusal", message: out.effect.message });
    }
  }
  return lastDraft();
}
