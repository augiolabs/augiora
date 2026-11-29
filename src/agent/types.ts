import type { FollowupClip } from "../scene/clip";
import type { PhotoLibrary } from "../scene/photo";
import type { AuthoredPart } from "../scene/types";
import type { TreeFile } from "./tree";

export type ToolCall = { id: string; name: string; arguments: string };

export type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  toolCalls?: ToolCall[];
  toolCallId?: string;
};

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type ModelUsage = { promptTokens: number; completionTokens: number; cost?: number };

export type ModelResult = { text?: string; toolCalls?: ToolCall[]; usage: ModelUsage };

export interface ModelProvider {
  chat(messages: Message[], tools: ToolSpec[]): Promise<ModelResult>;
}

export type SearchResult = { title: string; url: string; snippet: string };

export interface SearchProvider {
  search(q: string): Promise<SearchResult[]>;
}

/** Wraps one unit of work so a Workflow can cache it. Results must be JSON-serialisable. */
export type StepRunner = <T>(name: string, fn: () => Promise<T>) => Promise<T>;

/** Where the reader paused and what they asked before, in this reading session only (#1). Reader text, so DATA. */
export type ReaderContext = {
  position?: { part: number; kind: "main" | "followup"; title: string; second: number; said: string };
  earlier?: { question: string; status: string; answer?: { title: string; narration: string }; refusal?: string }[];
};

export type AgentInput = {
  question: string;
  /** The read-only file tree: `notes/`, `thread/` and `knowledge/` paths with their text. */
  files: TreeFile[];
  /** The agu's photo library (names to size, description, credit); a follow-up may place these photos, never new ones. */
  photos?: PhotoLibrary;
  reader?: ReaderContext;
  /** The recordings the creator opened to follow-ups; a draft may show one, muted under the narration. */
  clips?: Record<string, FollowupClip>;
  /**
   * The version's knowledge bundle as `knowledge/<path>` files: counted for the first message, loaded inside the first
   * tool step that reads the tree, so its text never becomes a step result.
   */
  knowledge?: { count: number; load: () => Promise<TreeFile[]> };
};

export type AgentDeps = {
  model: ModelProvider;
  search: SearchProvider;
  stepRunner?: StepRunner;
  /** Per-run spend cap in USD. When set, the run is refused once reported cost passes it, or when a response reports no cost. */
  maxCostUsd?: number;
};

export type RunUsage = {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  /** Sum of provider-reported cost; absent when any response did not report one. */
  cost?: number;
};

export type AgentEvent = { tool: string; input: unknown };

export type AgentResult =
  | { kind: "part"; part: AuthoredPart; usage: RunUsage; events: AgentEvent[] }
  | { kind: "refusal"; message: string; usage: RunUsage; events: AgentEvent[] };
