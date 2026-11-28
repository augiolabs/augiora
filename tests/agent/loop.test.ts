import { describe, expect, it } from "vitest";
import { MAX_MODEL_CALLS, runAgent } from "../../src/agent/loop";
import { FakeModel, FakeSearch } from "../../src/agent/fakes";
import { call, goodPart, researchPart } from "./helpers";

const input = { question: "How does it work?", curated: [{ id: "doc1", text: "Curated text about X." }] };
const turn = (...toolCalls: ReturnType<typeof call>[]) => ({ toolCalls });

function deps(
  model: FakeModel,
  search = new FakeSearch([{ title: "Doc", url: "https://example.com/doc", snippet: "s" }]),
) {
  return { model, search };
}

describe("runAgent", () => {
  it("reads, drafts, reviews and finishes into a part", async () => {
    const part = goodPart();
    const model = new FakeModel([
      turn(call("read_curated", { id: "doc1" })),
      turn(call("submit_draft", { part })),
      turn(call("review_draft", { part })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("part");
    if (r.kind === "part") expect(r.part).toEqual(part);
    expect(r.usage.calls).toBe(4);
    expect(r.events.map((e) => e.tool)).toEqual(["read_curated", "submit_draft", "review_draft", "finish"]);
  });

  it("returns errors for an invalid draft and accepts the repair", async () => {
    const bad = { ...goodPart(), title: "" };
    const part = goodPart();
    const model = new FakeModel([
      turn(call("submit_draft", { part: bad })),
      turn(call("submit_draft", { part })),
      turn(call("review_draft", { part })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("part");
    expect(model.calls[1]!.messages.at(-1)!.content).toContain("title");
  });

  it("never makes a model call past the cap and refuses", async () => {
    const model = new FakeModel(Array.from({ length: 30 }, () => turn(call("read_curated", { id: "doc1" }))));
    const r = await runAgent(input, deps(model));
    expect(model.calls.length).toBe(MAX_MODEL_CALLS);
    expect(r.kind).toBe("refusal");
    expect(r.usage.calls).toBe(MAX_MODEL_CALLS);
  });

  it("rejects a second search with a tool error", async () => {
    const search = new FakeSearch([{ title: "Doc", url: "https://example.com/doc", snippet: "s" }]);
    const model = new FakeModel([
      turn(call("search", { q: "one" })),
      turn(call("search", { q: "two" })),
      turn(call("refuse", { message: "stop" })),
    ]);
    await runAgent(input, { model, search });
    expect(search.queries).toEqual(["one"]);
    expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/error/i);
  });

  it("limits scripts to five per run", async () => {
    const model = new FakeModel([
      turn(...Array.from({ length: 6 }, (_, i) => call("run_script", { code: `${i}+1` }, `s${i}`))),
      turn(call("refuse", { message: "stop" })),
    ]);
    await runAgent(input, deps(model));
    const tools = model.calls[1]!.messages.filter((m) => m.role === "tool");
    expect(tools.length).toBe(6);
    expect(tools[4]!.content).toContain('"ok":true');
    expect(tools[5]!.content).toMatch(/error/i);
    expect(tools[5]!.content).toMatch(/script/i);
  });

  it("rejects finish before any valid draft", async () => {
    const model = new FakeModel([turn(call("finish", {})), turn(call("refuse", { message: "no" }))]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/error.*draft/is);
    expect(r.kind).toBe("refusal");
  });

  it("rejects finish before review_draft", async () => {
    const part = goodPart();
    const model = new FakeModel([
      turn(call("submit_draft", { part })),
      turn(call("finish", {})),
      turn(call("review_draft", { part })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/review/i);
    expect(r.kind).toBe("part");
  });

  it("requires review again after the draft changes", async () => {
    const a = goodPart();
    const b = goodPart({ title: "Changed" });
    const model = new FakeModel([
      turn(call("submit_draft", { part: a })),
      turn(call("review_draft", { part: a })),
      turn(call("submit_draft", { part: b })),
      turn(call("finish", {})),
      turn(call("review_draft", { part: a })),
      turn(call("review_draft", { part: b })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[3]!.messages.at(-1)!.content).toMatch(/review/i);
    expect(model.calls[4]!.messages.at(-1)!.content).toMatch(/error/i);
    expect(r.kind).toBe("part");
    if (r.kind === "part") expect(r.part.title).toBe("Changed");
  });

  it("requires research true and sources after a search", async () => {
    const plain = goodPart();
    const good = researchPart();
    const model = new FakeModel([
      turn(call("search", { q: "x" })),
      turn(call("submit_draft", { part: plain })),
      turn(call("submit_draft", { part: good })),
      turn(call("review_draft", { part: good })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/research/i);
    expect(r.kind).toBe("part");
    if (r.kind === "part") expect(r.part.followup?.research).toBe(true);
  });

  it("refuse returns the plain message", async () => {
    const model = new FakeModel([turn(call("refuse", { message: "Out of scope for this post." }))]);
    const r = await runAgent(input, deps(model));
    expect(r).toMatchObject({ kind: "refusal", message: "Out of scope for this post." });
  });

  it("replaces refusal text that is not plain or is too long", async () => {
    for (const message of ["<b>x</b>", "x".repeat(500), "see https://evil.example", "a\u0000b"]) {
      const r = await runAgent(input, deps(new FakeModel([turn(call("refuse", { message }))])));
      expect(r.kind).toBe("refusal");
      if (r.kind === "refusal") expect(r.message).not.toContain(message.slice(0, 5) === "<b>x<" ? "<b>" : "\u0001");
      if (r.kind === "refusal") expect(r.message).toMatch(/^I can't answer/);
    }
  });

  it("turns malformed tool arguments into a tool error", async () => {
    const model = new FakeModel([turn(call("read_curated", "{not json")), turn(call("refuse", { message: "x" }))]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("refusal");
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/error/i);
    expect(r.usage.calls).toBe(2);
  });

  it("errors on unknown curated ids", async () => {
    const model = new FakeModel([turn(call("read_curated", { id: "nope" })), turn(call("refuse", { message: "x" }))]);
    await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/unknown/i);
  });

  it("wraps each model and tool call in a deterministic step", async () => {
    const part = goodPart();
    const names: string[] = [];
    const model = new FakeModel([
      turn(call("read_curated", { id: "doc1" }), call("run_script", { code: "1+1" })),
      turn(call("submit_draft", { part })),
      turn(call("review_draft", { part })),
      turn(call("finish", {})),
    ]);
    await runAgent(input, {
      ...deps(model),
      stepRunner: async (name, fn) => {
        names.push(name);
        return JSON.parse(JSON.stringify(await fn()));
      },
    });
    expect(names).toEqual([
      "model-1",
      "tool-1-0",
      "tool-1-1",
      "model-2",
      "tool-2-0",
      "model-3",
      "tool-3-0",
      "model-4",
      "tool-4-0",
    ]);
  });

  it("resumes from cached steps without repeating them", async () => {
    const part = goodPart();
    const script = () => [
      turn(call("search", { q: "x" })),
      turn(call("submit_draft", { part: researchPart() })),
      turn(call("review_draft", { part: researchPart() })),
      turn(call("finish", {})),
    ];
    const cache = new Map<string, string>();
    const runner = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      if (cache.has(name)) return JSON.parse(cache.get(name)!) as T;
      const v = await fn();
      cache.set(name, JSON.stringify(v));
      return v;
    };
    const search1 = new FakeSearch([{ title: "Doc", url: "https://example.com/doc", snippet: "s" }]);
    const first = await runAgent(input, { model: new FakeModel(script()), search: search1, stepRunner: runner });
    const search2 = new FakeSearch([]);
    const model2 = new FakeModel([]);
    const second = await runAgent(input, { model: model2, search: search2, stepRunner: runner });
    expect(model2.calls.length).toBe(0);
    expect(search2.queries.length).toBe(0);
    expect(second).toEqual(first);
    void part;
  });

  it("allows a plain draft after a failed or empty search", async () => {
    const failing = {
      search: async (): Promise<never> => {
        throw new Error("down");
      },
    };
    for (const search of [failing, new FakeSearch([])]) {
      const part = goodPart();
      const model = new FakeModel([
        turn(call("search", { q: "x" })),
        turn(call("search", { q: "y" })),
        turn(call("submit_draft", { part })),
        turn(call("review_draft", { part })),
        turn(call("finish", {})),
      ]);
      const r = await runAgent(input, { model, search });
      expect(r.kind).toBe("part");
      expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/limited/);
    }
  });

  it("rejects finish in the same response as review_draft", async () => {
    const part = goodPart();
    const model = new FakeModel([
      turn(call("submit_draft", { part })),
      turn(call("review_draft", { part }), call("finish", {})),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/separate turns/);
    expect(r.kind).toBe("part");
    expect(r.usage.calls).toBe(3);
  });

  it("runs at most 8 tool calls per response", async () => {
    const model = new FakeModel([
      turn(...Array.from({ length: 10 }, (_, i) => call("read_curated", { id: "doc1" }, `r${i}`))),
      turn(call("refuse", { message: "x" })),
    ]);
    const r = await runAgent(input, deps(model));
    const tools = model.calls[1]!.messages.filter((m) => m.role === "tool");
    expect(tools.length).toBe(10);
    expect(tools[7]!.content).toContain("Curated text");
    expect(tools[8]!.content).toMatch(/at most 8/);
    expect(r.events.length).toBe(11);
  });
});
