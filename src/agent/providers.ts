import type { Message, ModelProvider, ModelResult, ToolSpec } from "./types";

export type OpenAiConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  extraBody?: Record<string, unknown>;
  requestTimeoutMs?: number;
  fetch?: typeof fetch;
};

function wire(m: Message): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant" && m.toolCalls?.length) {
    return {
      role: "assistant",
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: c.arguments },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

/** OpenAI-compatible chat completions client; OpenRouter is a different baseUrl. */
export function createOpenAiModel(cfg: OpenAiConfig): ModelProvider {
  const timeout = cfg.requestTimeoutMs ?? 60_000;
  const doFetch = cfg.fetch ?? fetch;
  return {
    async chat(messages: Message[], tools: ToolSpec[]): Promise<ModelResult> {
      const body = {
        ...cfg.extraBody,
        model: cfg.model,
        messages: messages.map(wire),
        ...(tools.length
          ? {
              tools: tools.map((t) => ({
                type: "function",
                function: { name: t.name, description: t.description, parameters: t.parameters },
              })),
            }
          : {}),
      };
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        const res = await doFetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify(body),
          signal: ctl.signal,
        });
        if (!res.ok) throw new Error(`model request failed with status ${res.status}`);
        const json = (await res.json()) as any;
        const msg = json?.choices?.[0]?.message;
        if (!msg) throw new Error("model response had no message");
        const u = json.usage ?? {};
        return {
          text: typeof msg.content === "string" && msg.content ? msg.content : undefined,
          toolCalls: Array.isArray(msg.tool_calls)
            ? msg.tool_calls.map((c: any) => ({
                id: String(c.id),
                name: String(c.function?.name),
                arguments:
                  typeof c.function?.arguments === "string"
                    ? c.function.arguments
                    : JSON.stringify(c.function?.arguments ?? {}),
              }))
            : undefined,
          usage: {
            promptTokens: Number(u.prompt_tokens ?? 0),
            completionTokens: Number(u.completion_tokens ?? 0),
            ...(typeof u.cost === "number" ? { cost: u.cost } : {}),
          },
        };
      } catch (e) {
        if (ctl.signal.aborted) throw new Error(`model request timed out after ${timeout} ms`);
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
