import { describe, expect, it } from "vitest";
import { MAX_GREPS, MAX_MODEL_CALLS, runAgent } from "../../src/agent/loop";
import { FakeModel, FakeSearch } from "../../src/agent/fakes";
import { MAX_PASSING_DRAFTS } from "../../src/agent/tools";
import { call, goodPart, researchPart } from "./helpers";

const input = { question: "How does it work?", files: [{ path: "notes/doc1.md", text: "Curated text about X." }] };
const turn = (...toolCalls: ReturnType<typeof call>[]) => ({ toolCalls });

function deps(
  model: FakeModel,
  search = new FakeSearch([{ title: "Doc", url: "https://example.com/doc", snippet: "s" }]),
) {
  return { model, search };
}

describe("runAgent", () => {
  it("reads, drafts and finishes into a part", async () => {
    const part = goodPart();
    const model = new FakeModel([
      turn(call("read_file", { path: "notes/doc1.md" })),
      turn(call("submit_draft", { part })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("part");
    if (r.kind === "part") expect(r.part).toEqual(part);
    expect(r.usage.calls).toBe(3);
    expect(r.events.map((e) => e.tool)).toEqual(["read_file", "submit_draft", "finish"]);
  });

  it("returns errors for an invalid draft and accepts the repair", async () => {
    const bad = { ...goodPart(), title: "" };
    const part = goodPart();
    const model = new FakeModel([
      turn(call("submit_draft", { part: bad })),
      turn(call("submit_draft", { part })),
      turn(call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("part");
    expect(model.calls[1]!.messages.at(-1)!.content).toContain("title");
  });

  it("never makes a model call past the cap and refuses", async () => {
    const model = new FakeModel(Array.from({ length: 30 }, () => turn(call("read_file", { path: "notes/doc1.md" }))));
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

  it("rejects a draft with a scene that shows nothing, naming the scene", async () => {
    const blank = goodPart({
      narration: "Here is [a]one idea. [b]And a second.",
      scenes: [...goodPart().scenes, { at: "b", elements: [] }],
    });
    const model = new FakeModel([turn(call("submit_draft", { part: blank })), turn(call("refuse", { message: "no" }))]);
    await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/scenes\[1\].*shows nothing/);
  });

  it("tells a model that has not drafted yet when five turns are left, once", async () => {
    const model = new FakeModel(Array.from({ length: 30 }, () => turn(call("read_file", { path: "notes/doc1.md" }))));
    await runAgent(input, deps(model));
    const warned = (i: number) =>
      model.calls[i]!.messages.some((m) => m.role === "user" && /5 turns left/.test(String(m.content)));
    expect(warned(MAX_MODEL_CALLS - 6)).toBe(false);
    expect(warned(MAX_MODEL_CALLS - 5)).toBe(true);
    expect(model.calls.at(-1)!.messages.filter((m) => /turns left/.test(String(m.content))).length).toBe(1);
  });

  it("ends with the last passing draft when the model turns run out", async () => {
    const model = new FakeModel([
      turn(call("submit_draft", { part: goodPart() })),
      ...Array.from({ length: 30 }, () => turn(call("read_file", { path: "notes/doc1.md" }))),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls.length).toBe(MAX_MODEL_CALLS);
    expect(r.kind).toBe("part");
  });

  it("ends with the last passing draft when the spend cap trips", async () => {
    const costly = (c: ReturnType<typeof call>) => ({
      toolCalls: [c],
      usage: { promptTokens: 1, completionTokens: 1, cost: 0.006 },
    });
    const drafted = new FakeModel([
      costly(call("submit_draft", { part: goodPart() })),
      costly(call("read_file", { path: "notes/doc1.md" })),
    ]);
    expect((await runAgent(input, { ...deps(drafted), maxCostUsd: 0.01 })).kind).toBe("part");
  });

  it(`finishes with the ${MAX_PASSING_DRAFTS}th passing draft instead of polishing on`, async () => {
    const model = new FakeModel(
      Array.from({ length: 10 }, (_, i) => turn(call("submit_draft", { part: goodPart({ title: `Draft ${i + 1}` }) }))),
    );
    const r = await runAgent(input, deps(model));
    expect(model.calls.length).toBe(MAX_PASSING_DRAFTS);
    if (r.kind !== "part") throw new Error(`expected a part, got ${r.kind}`);
    expect(r.part.title).toBe(`Draft ${MAX_PASSING_DRAFTS}`);
  });

  it("rejects finish before any valid draft", async () => {
    const model = new FakeModel([turn(call("finish", {})), turn(call("refuse", { message: "no" }))]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/error.*draft/is);
    expect(r.kind).toBe("refusal");
  });

  it("will not finish with an older draft after the last one was rejected", async () => {
    const a = goodPart();
    const b = goodPart({ title: "Changed" });
    const model = new FakeModel([
      turn(call("submit_draft", { part: a })),
      turn(call("submit_draft", { part: { ...b, title: "" } }), call("finish", {})),
      turn(call("submit_draft", { part: b }), call("finish", {})),
    ]);
    const r = await runAgent(input, deps(model));
    expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/last draft had errors/);
    expect(r.kind).toBe("part");
    if (r.kind === "part") expect(r.part.title).toBe("Changed");
  });

  it("holds a stack's code lines to the files too, naming the item", async () => {
    const files = [
      { path: "knowledge/src/a.ts", text: "export function add(a: number, b: number) {\n  return a + b;\n}\n" },
    ];
    const part = goodPart({
      scenes: [
        {
          at: "a",
          elements: [{ type: "stack", at: "a", items: [{ kind: "code", lines: ["return a + b;", "return a * b;"] }] }],
        },
      ],
    });
    const model = new FakeModel([turn(call("submit_draft", { part })), turn(call("refuse", { message: "no" }))]);
    await runAgent({ question: "q", files }, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toContain(
      'scenes[0].elements[0].items[0].lines[1]: \\"return a * b;\\" is not in any file',
    );
  });

  it("accepts code lines copied from the files and refuses invented ones, naming the line", async () => {
    const files = [
      { path: "knowledge/src/a.ts", text: "export function add(a: number, b: number) {\n  return a + b;\n}\n" },
    ];
    const code = (lines: string[]) =>
      goodPart({
        scenes: [{ at: "a", elements: [{ type: "code", at: "a", x: 60, y: 300, w: 900, lines }] }],
      });
    const copied = code(["export function add(a: number, …", "…", "return a + b;"]);
    const invented = code(["return a + b;", "return a * b;"]);
    const model = new FakeModel([
      turn(call("submit_draft", { part: invented })),
      turn(call("submit_draft", { part: copied }), call("finish", {})),
    ]);
    const r = await runAgent({ question: "q", files }, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toContain(
      'scenes[0].elements[0].lines[1]: \\"return a * b;\\" is not in any file',
    );
    expect(r.kind).toBe("part");
  });

  it("requires research true and sources after a search", async () => {
    const plain = goodPart();
    const good = researchPart();
    const model = new FakeModel([
      turn(call("search", { q: "x" })),
      turn(call("submit_draft", { part: plain })),
      turn(call("submit_draft", { part: good })),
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
    const model = new FakeModel([turn(call("read_file", "{not json")), turn(call("refuse", { message: "x" }))]);
    const r = await runAgent(input, deps(model));
    expect(r.kind).toBe("refusal");
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/error/i);
    expect(r.usage.calls).toBe(2);
  });

  it("errors on an unknown path and tells the model how to find one", async () => {
    const model = new FakeModel([turn(call("read_file", { path: "nope.md" })), turn(call("refuse", { message: "x" }))]);
    await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toMatch(/no file .*list_files/);
  });

  it("wraps each model and tool call in a deterministic step", async () => {
    const part = goodPart();
    const names: string[] = [];
    const model = new FakeModel([
      turn(call("read_file", { path: "notes/doc1.md" }), call("run_script", { code: "1+1" })),
      turn(call("submit_draft", { part })),
      turn(call("finish", {})),
    ]);
    await runAgent(input, {
      ...deps(model),
      stepRunner: async (name, fn) => {
        names.push(name);
        return JSON.parse(JSON.stringify(await fn()));
      },
    });
    expect(names).toEqual(["model-1", "tool-1-0", "tool-1-1", "model-2", "tool-2-0", "model-3", "tool-3-0"]);
  });

  it("resumes from cached steps without repeating them", async () => {
    const part = goodPart();
    const script = () => [
      turn(call("search", { q: "x" })),
      turn(call("submit_draft", { part: researchPart() })),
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
        turn(call("finish", {})),
      ]);
      const r = await runAgent(input, { model, search });
      expect(r.kind).toBe("part");
      expect(model.calls[2]!.messages.at(-1)!.content).toMatch(/limited/);
    }
  });

  it("lists notes and thread paths and counts knowledge files in the question block", async () => {
    const model = new FakeModel([turn(call("refuse", { message: "x" }))]);
    const files = [
      { path: "notes/source.md", text: "post" },
      { path: "thread/part-1.md", text: "# Part 1" },
      { path: "knowledge/a.ts", text: "a" },
      { path: "knowledge/b.ts", text: "b" },
    ];
    await runAgent({ question: "q", files }, deps(model));
    const block = JSON.parse(model.calls[0]!.messages[1]!.content!.split("\n")[1]!);
    expect(block.files).toEqual(["notes/source.md", "thread/part-1.md"]);
    expect(block.knowledge_files).toBe(2);
  });

  it("adds the reader block only when it holds a position or earlier questions", async () => {
    const reader = {
      position: { part: 2, kind: "main" as const, title: "Two", second: 14, said: "the second idea" },
      earlier: [{ question: "What is X?", status: "done", answer: { title: "X", narration: "X is a thing." } }],
    };
    const withReader = new FakeModel([turn(call("refuse", { message: "x" }))]);
    await runAgent({ ...input, reader }, deps(withReader));
    const first = withReader.calls[0]!.messages[1]!.content!;
    expect(first).toContain("<<<DATA reader>>>");
    expect(JSON.parse(first.split("<<<DATA reader>>>\n")[1]!.split("\n")[0]!)).toEqual(reader);
    const empty = new FakeModel([turn(call("refuse", { message: "x" }))]);
    await runAgent({ ...input, reader: { earlier: [] } }, deps(empty));
    expect(empty.calls[0]!.messages[1]!.content).not.toContain("<<<DATA reader>>>");
  });

  it("lets run_script read the tree", async () => {
    const model = new FakeModel([
      turn(call("run_script", { code: 'files.read("notes/doc1.md").length' })),
      turn(call("refuse", { message: "x" })),
    ]);
    await runAgent(input, deps(model));
    expect(model.calls[1]!.messages.at(-1)!.content).toContain(`"value":${"Curated text about X.".length}`);
  });

  it("caps grep at MAX_GREPS per run, counted across turns", async () => {
    const model = new FakeModel([
      turn(...Array.from({ length: 8 }, (_, i) => call("grep", { pattern: "X" }, `g${i}`))),
      turn(...Array.from({ length: 8 }, (_, i) => call("grep", { pattern: "X" }, `h${i}`))),
      turn(...Array.from({ length: 5 }, (_, i) => call("grep", { pattern: "X" }, `k${i}`))),
      turn(call("refuse", { message: "x" })),
    ]);
    await runAgent(input, deps(model));
    const tools = model.calls[3]!.messages.filter((m) => m.role === "tool");
    expect(tools[0]!.content).toContain('"line":1');
    expect(tools[MAX_GREPS - 1]!.content).toContain('"line":1');
    expect(tools[MAX_GREPS]!.content).toMatch(/limited to 20 searches/);
  });

  it("runs at most 8 tool calls per response", async () => {
    const model = new FakeModel([
      turn(...Array.from({ length: 10 }, (_, i) => call("read_file", { path: "notes/doc1.md" }, `r${i}`))),
      turn(call("refuse", { message: "x" })),
    ]);
    const r = await runAgent(input, deps(model));
    const tools = model.calls[1]!.messages.filter((m) => m.role === "tool");
    expect(tools.length).toBe(10);
    expect(tools[7]!.content).toContain("Curated text");
    expect(tools[8]!.content).toMatch(/at most 8/);
    expect(r.events.length).toBe(11);
  });

  describe("recordings opened to follow-ups", () => {
    const clips = {
      gate: {
        width: 1170,
        height: 2616,
        duration: 7.87,
        mp4: "/m/x/gate.mp4",
        poster: "/m/x/gate.jpg",
        kind: "browser" as const,
        description: "The gate from the bridge.",
        timeline: [{ from: 1, to: 4, what: "the towers" }],
      },
    };
    const withClip = (n: number) =>
      goodPart({
        narration: "Here is [a]one idea and [b]another.",
        scenes: [
          {
            at: "a",
            elements: [{ type: "clip", at: "a", layout: "single", panes: [{ src: "gate", from: 1, to: 4 }] }],
          },
          ...(n > 1
            ? [
                {
                  at: "b",
                  elements: [{ type: "clip" as const, at: "b", layout: "single" as const, panes: [{ src: "gate" }] }],
                },
              ]
            : []),
        ],
      });

    it("lists them in the question message and accepts one in a draft", async () => {
      const model = new FakeModel([turn(call("submit_draft", { part: withClip(1) }), call("finish", {}))]);
      const r = await runAgent({ ...input, clips }, deps(model));
      const block = JSON.parse(model.calls[0]!.messages[1]!.content!.split("\n")[1]!);
      expect(block.clips).toEqual([
        {
          name: "gate",
          kind: "browser",
          seconds: 7.9,
          description: "The gate from the bridge.",
          timeline: "clips/gate.md",
        },
      ]);
      expect(r.kind).toBe("part");
    });

    it("refuses a second recording in one follow-up, and any recording when none is open", async () => {
      const two = new FakeModel([
        turn(call("submit_draft", { part: withClip(2) })),
        turn(call("refuse", { message: "x" })),
      ]);
      await runAgent({ ...input, clips }, deps(two));
      expect(two.calls[1]!.messages.at(-1)!.content).toMatch(/at most 1 recording/);
      const none = new FakeModel([
        turn(call("submit_draft", { part: withClip(1) })),
        turn(call("refuse", { message: "x" })),
      ]);
      await runAgent(input, deps(none));
      expect(none.calls[1]!.messages.at(-1)!.content).toMatch(/opened to follow-ups \(none here\)/);
    });
  });
});
