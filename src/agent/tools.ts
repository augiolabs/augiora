import type { PhotoLibrary } from "../scene/photo";
import { validatePart } from "../scene/validate";
import type { AuthoredPart } from "../scene/types";
import { FIXED_REFUSAL } from "./prompt";
import { runScript } from "./sandbox";
import type { SearchProvider, SearchResult, ToolCall, ToolSpec } from "./types";

export const MAX_MODEL_CALLS = 12;
export const MAX_SEARCHES = 1;
export const MAX_SCRIPTS = 5;
export const MAX_CALLS_PER_TURN = 8;
export const MAX_SCRIPT_OUTPUT = 20_000;
export const MAX_REFUSAL = 500;

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required });
const partSchema = { type: "object", description: "The full part object." };

export const TOOLS: ToolSpec[] = [
  {
    name: "read_curated",
    description: "Read one curated document by id.",
    parameters: obj({ id: { type: "string" } }, ["id"]),
  },
  {
    name: "search",
    description: "Web search. Allowed once per run.",
    parameters: obj({ q: { type: "string" } }, ["q"]),
  },
  {
    name: "run_script",
    description: "Run JavaScript in a sandbox (no network). The last expression is returned.",
    parameters: obj({ code: { type: "string" } }, ["code"]),
  },
  {
    name: "submit_draft",
    description: "Validate and store the draft part.",
    parameters: obj({ part: partSchema }, ["part"]),
  },
  {
    name: "review_draft",
    description: "Final check of the exact submitted draft.",
    parameters: obj({ part: partSchema }, ["part"]),
  },
  { name: "finish", description: "End the run with the reviewed draft.", parameters: obj({}, []) },
  {
    name: "refuse",
    description: "End the run without an answer. Plain text under 500 characters.",
    parameters: obj({ message: { type: "string" } }, ["message"]),
  },
];

/** What the loop knows between tool calls. Rebuilt from effects, so cached steps replay correctly. */
export type ToolState = {
  curated: Record<string, string>;
  /** Library photos a draft may place by name. */
  photos: PhotoLibrary;
  draft?: AuthoredPart;
  reviewed: boolean;
  /** The single search was spent, whether or not it returned anything. */
  searchUsed: boolean;
  /** Search returned results, so the draft must cite them. */
  searched: boolean;
  /** Model call number in which the current draft was reviewed. */
  reviewedAt?: number;
  searchUrls: string[];
  scripts: number;
};

export type Effect =
  | { kind: "draft"; part: AuthoredPart }
  | { kind: "reviewed" }
  | { kind: "searched"; urls: string[] }
  | { kind: "script" }
  | { kind: "done" }
  | { kind: "refuse"; message: string };

export type ToolOutcome = { output: Record<string, unknown>; effect?: Effect };

export function applyEffect(s: ToolState, e: Effect | undefined): void {
  if (!e) return;
  if (e.kind === "draft") {
    s.draft = e.part;
    s.reviewed = false;
  } else if (e.kind === "reviewed") s.reviewed = true;
  else if (e.kind === "searched") {
    s.searchUsed = true;
    s.searched = e.urls.length > 0;
    s.searchUrls = e.urls;
  } else if (e.kind === "script") s.scripts++;
}

export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

const err = (message: string): ToolOutcome => ({ output: { error: message } });

export function plainRefusal(message: unknown): string {
  if (typeof message !== "string") return FIXED_REFUSAL;
  const m = message.trim();
  if (m.length === 0 || m.length >= MAX_REFUSAL) return FIXED_REFUSAL;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f<>`]|https?:|www\.|\]\(/i.test(m)) return FIXED_REFUSAL;
  return m;
}

function parseArgs(c: ToolCall): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  let v: unknown;
  try {
    v = c.arguments.trim() === "" ? {} : JSON.parse(c.arguments);
  } catch {
    return { ok: false, error: `arguments for ${c.name} are not valid JSON` };
  }
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return { ok: false, error: `arguments for ${c.name} must be a JSON object` };
  return { ok: true, args: v as Record<string, unknown> };
}

/** The value that is logged as the call's input in the audit trail. */
export function auditInput(c: ToolCall): unknown {
  try {
    return c.arguments.trim() === "" ? {} : JSON.parse(c.arguments);
  } catch {
    return { malformed: c.arguments.slice(0, 500) };
  }
}

function checkSearchRules(s: ToolState, part: AuthoredPart): string | undefined {
  const f = part.followup;
  if (s.searched) {
    if (!f || f.research !== true) return "you used search, so followup.research must be true";
    if (f.sources.length === 0) return "you used search, so followup.sources needs at least one source";
    const bad = f.sources.find((x) => !s.searchUrls.includes(x.url));
    if (bad) return `source ${bad.url} was not in the search results`;
  } else if (f && (f.research || f.sources.length > 0)) {
    return "followup.research and sources are only for answers that used search";
  }
  return undefined;
}

export async function executeTool(
  c: ToolCall,
  s: Readonly<ToolState>,
  search: SearchProvider,
  callNo = 0,
): Promise<ToolOutcome> {
  if (!TOOLS.some((t) => t.name === c.name))
    return err(`unknown tool ${JSON.stringify(c.name)}; use one of ${TOOLS.map((t) => t.name).join(", ")}`);
  const p = parseArgs(c);
  if (!p.ok) return err(p.error);
  const a = p.args;
  try {
    switch (c.name) {
      case "read_curated": {
        if (typeof a.id !== "string") return err("id must be a string");
        if (!Object.hasOwn(s.curated, a.id))
          return err(
            `unknown curated id ${JSON.stringify(a.id)}; known ids: ${Object.keys(s.curated).join(", ") || "none"}`,
          );
        return { output: { id: a.id, text: s.curated[a.id] } };
      }
      case "search": {
        if (typeof a.q !== "string" || a.q.trim() === "" || a.q.length > 300)
          return err("q must be a non-empty string of at most 300 characters");
        if (s.searchUsed) return err(`search is limited to ${MAX_SEARCHES} per run and was already used`);
        let results: SearchResult[];
        try {
          results = (await search.search(a.q)).slice(0, 8);
        } catch {
          return { output: { error: "search failed; continue without it" }, effect: { kind: "searched", urls: [] } };
        }
        return { output: { results }, effect: { kind: "searched", urls: results.map((r) => r.url) } };
      }
      case "run_script": {
        if (typeof a.code !== "string") return err("code must be a string");
        if (s.scripts >= MAX_SCRIPTS) return err(`run_script is limited to ${MAX_SCRIPTS} scripts per run`);
        const r = await runScript(a.code);
        const json = JSON.stringify(r) ?? '{"ok":false}';
        const out =
          json.length > MAX_SCRIPT_OUTPUT ? { ok: r.ok, truncated: true, output: json.slice(0, MAX_SCRIPT_OUTPUT) } : r;
        return { output: out, effect: { kind: "script" } };
      }
      case "submit_draft": {
        const v = validatePart(a.part, { photos: s.photos });
        if (!v.ok) return { output: { ok: false, error: "draft is invalid", errors: v.errors } };
        const rule = checkSearchRules(s as ToolState, v.part);
        if (rule) return { output: { ok: false, error: rule } };
        return {
          output: { ok: true, next: "call review_draft with this exact draft, then finish" },
          effect: { kind: "draft", part: v.part },
        };
      }
      case "review_draft": {
        if (!s.draft) return err("no valid draft yet; call submit_draft first");
        if (stable(a.part) !== stable(s.draft))
          return err(
            "the part does not match the submitted draft; pass the exact draft, or submit the changed one first",
          );
        const rule = checkSearchRules(s as ToolState, s.draft);
        if (rule) return err(rule);
        return {
          output: {
            ok: true,
            draft: s.draft,
            sources: s.draft.followup?.sources ?? [],
            next: "if it is correct, call finish",
          },
          effect: { kind: "reviewed" },
        };
      }
      case "finish": {
        if (!s.draft) return err("no valid draft yet; call submit_draft first");
        if (!s.reviewed) return err("the current draft has not been reviewed; call review_draft with it first");
        if (s.reviewedAt === undefined || s.reviewedAt >= callNo)
          return err("review_draft and finish must be in separate turns; read the review result, then call finish");
        return { output: { ok: true }, effect: { kind: "done" } };
      }
      case "refuse":
        return { output: { ok: true }, effect: { kind: "refuse", message: plainRefusal(a.message) } };
    }
  } catch (e) {
    return err(`tool failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
  return err("unreachable");
}
