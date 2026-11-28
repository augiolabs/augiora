import type { Message, ModelProvider, ModelResult, SearchProvider, SearchResult, ToolSpec } from "./types";

type Turn = Partial<Omit<ModelResult, "usage">> & { usage?: ModelResult["usage"] };

/** Scripted model: returns the next turn each call and records what it was sent. */
export class FakeModel implements ModelProvider {
  calls: { messages: Message[]; tools: ToolSpec[] }[] = [];
  constructor(private turns: Turn[]) {}
  async chat(messages: Message[], tools: ToolSpec[]): Promise<ModelResult> {
    this.calls.push({ messages: structuredClone(messages), tools });
    const t = this.turns[this.calls.length - 1];
    if (!t) throw new Error("FakeModel: no scripted turn left");
    return { ...t, usage: t.usage ?? { promptTokens: 1, completionTokens: 1 } };
  }
}

export class FakeSearch implements SearchProvider {
  queries: string[] = [];
  constructor(private results: SearchResult[]) {}
  async search(q: string): Promise<SearchResult[]> {
    this.queries.push(q);
    return this.results;
  }
}
