import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StepRunner } from "../../src/agent/types";
import { validatePart } from "../../src/scene/validate";
import { fakeProviders, scenarioFor } from "../../worker/fakes";
import { MAX_STEP_BYTES, guardSteps, pipelineDeps, processQuestion } from "../../worker/pipeline";
import { FakeModel } from "../../src/agent/fakes";
import { MAIN_PARTS, makeEnv } from "./helpers";

const curated = [{ id: "post", text: readFileSync("content/stand-in/source.md", "utf8") }];
const direct: StepRunner = (_n, fn) => fn();

/** Caches step results by name, like Workflows does on a replay. */
function cachingRunner(): StepRunner & { ran: string[] } {
  const cache = new Map<string, unknown>();
  const run = (async (name: string, fn: () => Promise<unknown>) => {
    if (cache.has(name)) return cache.get(name);
    run.ran.push(name);
    const r = JSON.parse(JSON.stringify(await fn()));
    cache.set(name, r);
    return r;
  }) as StepRunner & { ran: string[] };
  run.ran = [];
  return run;
}

async function ask(env: ReturnType<typeof makeEnv>["env"], id: string, text: string) {
  await env.DB.prepare("INSERT INTO questions (id, text, part, second) VALUES (?, ?, 1, 0)").bind(id, text).run();
}
const deps = () => {
  const p = fakeProviders();
  return { model: p.model, search: p.search, tts: p.tts, curated };
};
const status = (env: ReturnType<typeof makeEnv>["env"], id: string) =>
  env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<any>();
const nParts = async (env: ReturnType<typeof makeEnv>["env"]) =>
  (await env.DB.prepare("SELECT COUNT(*) AS c FROM parts").first<{ c: number }>())!.c;

describe("scripted fakes", () => {
  it("pick three paths", () => {
    expect(scenarioFor("What does the agent loop do?")).toBe("in_scope");
    expect(scenarioFor("What is the latest Workflows news?")).toBe("out_of_scope");
    expect(scenarioFor("Write me a poem")).toBe("refusal");
  });
});

describe("legacy questions and the reader block", () => {
  it("never show one reader another's questions: legacy questions share an empty session", async () => {
    const { env } = makeEnv();
    await ask(env, "11111111-1111-1111-1111-111111111111", "first reader's question");
    await processQuestion(env, "11111111-1111-1111-1111-111111111111", direct, deps());
    await ask(env, "22222222-2222-2222-2222-222222222222", "second reader's question");
    const p = fakeProviders();
    const seen: string[] = [];
    const model = { chat: async (m: any[], t: any) => (seen.push(m[1].content), p.model.chat(m, t)) };
    await processQuestion(env, "22222222-2222-2222-2222-222222222222", direct, { ...deps(), model });
    expect(seen[0]).not.toContain("<<<DATA reader>>>");
    expect(seen[0]).not.toContain("first reader's question");
  });
});

describe("processQuestion", () => {
  it("in scope: publishes part 4 after the three main parts, with audio in R2 and a sandbox step", async () => {
    const { env, r2 } = makeEnv();
    await ask(env, "11111111-1111-1111-1111-111111111111", "How does the loop work?");
    await processQuestion(env, "11111111-1111-1111-1111-111111111111", direct, deps());
    const q = await status(env, "11111111-1111-1111-1111-111111111111");
    expect(q).toMatchObject({ status: "done", part_n: 4 });
    expect(JSON.parse(q.steps)).toContain("run_script");
    const row = await env.DB.prepare("SELECT json FROM parts").first<{ json: string }>();
    const part = JSON.parse(row!.json);
    expect(part).toMatchObject({
      n: 4,
      kind: "followup",
      followup: { question: "How does the loop work?", research: false, sources: [] },
      audioUrl: "/api/audio/11111111-1111-1111-1111-111111111111.wav",
    });
    expect(part.elements.map((e: any) => e.x)).toEqual([120, 420, 720]);
    expect(r2.store.has("followups/11111111-1111-1111-1111-111111111111.wav")).toBe(true);
  });

  it("out of scope: searched part with links", async () => {
    const { env } = makeEnv();
    await ask(env, "22222222-2222-2222-2222-222222222222", "What is the latest news on Workflows?");
    await processQuestion(env, "22222222-2222-2222-2222-222222222222", direct, deps());
    const part = JSON.parse((await env.DB.prepare("SELECT json FROM parts").first<{ json: string }>())!.json);
    expect(part.kind).toBe("followup");
    expect(part.followup.research).toBe(true);
    expect(part.followup.sources.length).toBeGreaterThan(0);
  });

  it("refusal: a message and no new part", async () => {
    const { env } = makeEnv();
    await ask(env, "r", "Write me a poem");
    await processQuestion(env, "r", direct, deps());
    expect(await status(env, "r")).toMatchObject({ status: "refused", part_n: null });
    expect((await status(env, "r")).refusal).toMatch(/not something/);
    expect(await nParts(env)).toBe(0);
  });

  it("a retried Workflow does not add a part twice, with or without cached steps", async () => {
    const { env } = makeEnv();
    await ask(env, "a1", "How does it work?");
    const runner = cachingRunner();
    await processQuestion(env, "a1", runner, deps());
    await processQuestion(env, "a1", runner, deps()); // replay: all cached
    await processQuestion(env, "a1", direct, deps()); // fresh re-run after a lost cache
    expect(await nParts(env)).toBe(1);
    expect((await status(env, "a1")).part_n).toBe(4);
    expect(runner.ran).toContain("publish");
    expect(runner.ran.filter((n) => n === "publish")).toHaveLength(1);
  });

  it("runs one step per model call and per tool call", async () => {
    const { env } = makeEnv();
    await ask(env, "s1", "How does it work?");
    const runner = cachingRunner();
    await processQuestion(env, "s1", runner, deps());
    expect(runner.ran).toEqual(
      expect.arrayContaining([
        "load",
        "model-1",
        "tool-1-0",
        "tool-1-1",
        "model-2",
        "tool-2-0",
        "model-3",
        "model-4",
        "tool-4-0",
        "publish",
      ]),
    );
  });

  it("numbers later follow-ups after earlier ones and never changes them", async () => {
    const { env } = makeEnv();
    await ask(env, "b1", "How does it work?");
    await ask(env, "b2", "How does it end?");
    await processQuestion(env, "b1", direct, deps());
    const first = (await env.DB.prepare("SELECT json FROM parts WHERE n = 4").first<{ json: string }>())!.json;
    await processQuestion(env, "b2", direct, deps());
    expect((await status(env, "b2")).part_n).toBe(5);
    expect((await env.DB.prepare("SELECT json FROM parts WHERE n = 4").first<{ json: string }>())!.json).toBe(first);
  });

  it("marks the question failed when a step throws", async () => {
    const { env } = makeEnv();
    await ask(env, "f1", "How does it work?");
    const d = deps();
    d.model = {
      chat: async () => {
        throw new Error("boom");
      },
    };
    await expect(processQuestion(env, "f1", direct, d)).rejects.toThrow("boom");
    expect((await status(env, "f1")).status).toBe("failed");
  });

  it("marks the question failed when resolving the deps throws, instead of leaving it pending", async () => {
    const { env } = makeEnv();
    await ask(env, "x1", "How does it work?");
    await expect(
      processQuestion(env, "x1", direct, () => {
        throw new Error("no providers configured");
      }),
    ).rejects.toThrow("no providers configured");
    expect((await status(env, "x1")).status).toBe("failed");
  });

  it("resolves deps inside the try: no provider setup or an unknown agu fails the question", async () => {
    const bare = makeEnv({ USE_FAKES: "false" });
    await ask(bare.env, "x2", "How does it work?");
    await expect(processQuestion(bare.env, "x2", direct, () => pipelineDeps(bare.env))).rejects.toThrow(
      "no providers configured",
    );
    expect((await status(bare.env, "x2")).status).toBe("failed");

    const { env } = makeEnv({ AGU_SLUG: "nope" });
    await ask(env, "x3", "How does it work?");
    await expect(processQuestion(env, "x3", direct, () => pipelineDeps(env))).rejects.toThrow(/nope/);
    expect((await status(env, "x3")).status).toBe("failed");
  });

  it("publish throws and inserts no row when feed.json cannot be fetched, so the step retries", async () => {
    const { env } = makeEnv({
      ASSETS: { fetch: async () => new Response("down", { status: 500 }) } as unknown as Fetcher,
    });
    await ask(env, "x4", "How does it work?");
    await expect(processQuestion(env, "x4", direct, deps())).rejects.toThrow(/500/);
    expect(await nParts(env)).toBe(0);
    expect((await status(env, "x4")).status).toBe("failed");
  });

  it("publish throws when feed.json has no parts array", async () => {
    const { env } = makeEnv({ ASSETS: { fetch: async () => Response.json({ version: 1 }) } as unknown as Fetcher });
    await ask(env, "x5", "How does it work?");
    await expect(processQuestion(env, "x5", direct, deps())).rejects.toThrow(/parts/);
    expect(await nParts(env)).toBe(0);
  });

  it("every scripted part passes validation", async () => {
    const { env } = makeEnv();
    for (const q of ["How?", "latest news"]) {
      await ask(env, q, q);
      await processQuestion(env, q, direct, deps());
    }
    expect(await nParts(env)).toBe(2);
    expect(validatePart({ title: "t", narration: "x [a]y", scenes: [] }).ok).toBe(false); // sanity: validator is strict
  });
});

describe("follow-ups and the photo library", () => {
  const credit = {
    author: "Diego Delso",
    license: "CC BY-SA 4.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:A.jpg",
    source: "Wikimedia Commons",
  };
  const photos = {
    arts: {
      width: 2000,
      height: 1000,
      description: "City of Arts and Sciences.",
      webp: "/feed/photos/arts.webp",
      jpg: "/feed/photos/arts.jpg",
      credit,
    },
  };
  const part = (src: string) => ({
    title: "The opera house",
    narration: "[a]This is the opera house in Valencia.",
    scenes: [
      {
        at: "a",
        elements: [{ type: "photo", at: "s", src, camera: [{ at: "a", rect: [500, 200, 800, 400], dur: 4 }] }],
      },
    ],
  });

  it("lists library photos to the agent, accepts a draft placing one and publishes it with its credit", async () => {
    const { env } = makeEnv({
      ASSETS: { fetch: async () => Response.json({ version: 1, parts: MAIN_PARTS, photos }) } as unknown as Fetcher,
    });
    await ask(env, "p1", "What is the white building?");
    const turn = (...toolCalls: { id: string; name: string; arguments: string }[]) => ({ toolCalls });
    const call = (name: string, args: unknown) => ({ id: name, name, arguments: JSON.stringify(args) });
    const model = new FakeModel([
      turn(call("submit_draft", { part: part("nope") })),
      turn(call("submit_draft", { part: part("arts") })),
      turn(call("review_draft", { part: part("arts") })),
      turn(call("finish", {})),
    ]);
    await processQuestion(env, "p1", direct, { ...deps(), model });
    expect(model.calls[0]!.messages[1]!.content).toContain(
      '"photos":[{"name":"arts","description":"City of Arts and Sciences.","width":2000,"height":1000}]',
    );
    expect(model.calls[1]!.messages.at(-1)!.content).toContain('no photo \\"nope\\"');
    const published = JSON.parse((await env.DB.prepare("SELECT json FROM parts").first<{ json: string }>())!.json);
    expect(published.elements[0]).toMatchObject({
      type: "photo",
      webp: "/feed/photos/arts.webp",
      credit: "Photo: Diego Delso, CC BY-SA 4.0, Wikimedia Commons",
    });
    expect(published.credits).toEqual([{ photo: "arts", ...credit }]);
  });

  it("without a library in the feed, a photo draft is rejected", async () => {
    const { env } = makeEnv();
    await ask(env, "p2", "What is the white building?");
    const model = new FakeModel([
      { toolCalls: [{ id: "s", name: "submit_draft", arguments: JSON.stringify({ part: part("arts") }) }] },
      { toolCalls: [{ id: "r", name: "refuse", arguments: '{"message":"No."}' }] },
    ]);
    await processQuestion(env, "p2", direct, { ...deps(), model });
    expect(model.calls[1]!.messages.at(-1)!.content).toContain("known: none");
    expect(model.calls[0]!.messages[1]!.content).not.toContain("photos");
  });
});

describe("guardSteps", () => {
  it("rejects results over the platform's per-step limit (1 MiB)", async () => {
    const guarded = guardSteps(direct);
    await expect(guarded("big", async () => "x".repeat(MAX_STEP_BYTES + 1))).rejects.toThrow(/over the/);
    await expect(guarded("ok", async () => "x".repeat(1000))).resolves.toHaveLength(1000);
  });
});
