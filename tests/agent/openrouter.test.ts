import { describe, expect, it } from "vitest";
import { FakeModel, FakeSearch } from "../../src/agent/fakes";
import { runAgent } from "../../src/agent/loop";
import { DEFAULT_MODEL, OPENROUTER_BASE_URL, createOpenRouterModel } from "../../src/agent/openrouter";
import { FIXED_REFUSAL } from "../../src/agent/prompt";
import { call, goodPart } from "./helpers";

const input = { question: "How does it work?", files: [{ path: "notes/doc1.md", text: "Curated text." }] };
const search = new FakeSearch([]);
const priced = (cost?: number) => ({ promptTokens: 1, completionTokens: 1, ...(cost === undefined ? {} : { cost }) });

describe("createOpenRouterModel", () => {
  it("posts to OpenRouter with zero-data-retention routing, usage accounting and the chosen model", async () => {
    let url = "";
    let body: any;
    let auth = "";
    const f = (async (u: string, init: RequestInit) => {
      url = u;
      body = JSON.parse(String(init.body));
      auth = new Headers(init.headers).get("authorization") ?? "";
      return Response.json({
        choices: [{ message: { content: "hi" } }],
        usage: { prompt_tokens: 3, completion_tokens: 2, cost: 0.0001 },
      });
    }) as unknown as typeof fetch;
    const m = createOpenRouterModel({ apiKey: "test-key", fetch: f });
    const r = await m.chat([{ role: "user", content: "q" }], []);
    expect(url).toBe(`${OPENROUTER_BASE_URL}/chat/completions`);
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(DEFAULT_MODEL).toBe("deepseek/deepseek-v4.1-flash");
    expect(body.provider).toEqual({ zdr: true });
    expect(body.usage).toEqual({ include: true });
    expect(auth).toBe("Bearer test-key");
    expect(r.usage.cost).toBe(0.0001);
  });

  it("uses an explicit model id", async () => {
    let body: any;
    const f = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return Response.json({ choices: [{ message: { content: "x" } }], usage: {} });
    }) as unknown as typeof fetch;
    await createOpenRouterModel({ apiKey: "k", model: "z-ai/glm-5.3-flash", fetch: f }).chat(
      [{ role: "user", content: "q" }],
      [],
    );
    expect(body.model).toBe("z-ai/glm-5.3-flash");
  });
});

describe("runAgent spend cap", () => {
  it("refuses once reported spend passes maxCostUsd, without another model call", async () => {
    const part = goodPart();
    const model = new FakeModel([
      { toolCalls: [call("submit_draft", { part })], usage: priced(0.03) },
      { toolCalls: [call("review_draft", { part })], usage: priced(0.03) },
      { toolCalls: [call("finish", {})], usage: priced(0.001) },
    ]);
    const r = await runAgent(input, { model, search, maxCostUsd: 0.05 });
    expect(r).toMatchObject({ kind: "refusal", message: FIXED_REFUSAL });
    expect(model.calls).toHaveLength(2);
  });

  it("refuses when a response reports no cost, since the cap cannot be enforced", async () => {
    const model = new FakeModel([{ toolCalls: [call("read_file", { path: "notes/doc1.md" })], usage: priced() }, {}]);
    const r = await runAgent(input, { model, search, maxCostUsd: 0.05 });
    expect(r.kind).toBe("refusal");
    expect(model.calls).toHaveLength(1);
  });

  it("finishes normally under the cap", async () => {
    const part = goodPart();
    const model = new FakeModel([
      { toolCalls: [call("submit_draft", { part })], usage: priced(0.001) },
      { toolCalls: [call("review_draft", { part })], usage: priced(0.001) },
      { toolCalls: [call("finish", {})], usage: priced(0.001) },
    ]);
    expect((await runAgent(input, { model, search, maxCostUsd: 0.05 })).kind).toBe("part");
  });
});
