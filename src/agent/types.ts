import type { PhotoLibrary } from "../scene/photo";
import type { AuthoredPart } from "../scene/types";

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

export type AgentInput = {
  question: string;
  curated: { id: string; text: string }[];
  /** The agu's photo library (names to size, description, credit); a follow-up may place these photos, never new ones. */
  photos?: PhotoLibrary;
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
