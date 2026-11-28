import { describe, expect, it } from "vitest";
import type { StepRunner } from "../../src/agent/types";
import { followupParts } from "../../worker/feed";
import { fakeProviders } from "../../worker/fakes";
import { processQuestion } from "../../worker/pipeline";
import { makeEnv } from "./helpers";

const direct: StepRunner = (_n, fn) => fn();

describe("the single-augio mode next to augio follow-ups", () => {
  it("its feed never returns another augio's private follow-ups", async () => {
    const { env } = makeEnv();
    await env.DB.prepare(
      "INSERT INTO parts (augio_id, session_id, n, question_id, json) VALUES ('g1', 's1', 1, 'q-secret', ?)",
    )
      .bind(JSON.stringify({ n: 4, title: "Secret reader question" }))
      .run();
    await env.DB.prepare("INSERT INTO parts (n, question_id, json) VALUES (4, 'q-legacy', ?)")
      .bind(JSON.stringify({ n: 4, title: "Public follow-up" }))
      .run();
    expect((await followupParts(env.DB)).map((p) => (p as unknown as { title: string }).title)).toEqual([
      "Public follow-up",
    ]);
  });

  it("numbers its follow-ups from its own parts only", async () => {
    const { env } = makeEnv();
    // an augio session already holds follow-up number 9; the single-augio thread (3 main parts) must still get part 4
    await env.DB.prepare(
      "INSERT INTO parts (augio_id, session_id, n, question_id, json) VALUES ('g1', 's1', 9, 'q-other', '{}')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO questions (id, text, part, second) VALUES ('legacy-q', 'How does the loop work?', 1, 0)",
    ).run();
    const p = fakeProviders();
    await processQuestion(env, "legacy-q", direct, {
      model: p.model,
      search: p.search,
      tts: p.tts,
      curated: [{ id: "post", text: "x" }],
    });
    expect(await env.DB.prepare("SELECT status, part_n FROM questions WHERE id = 'legacy-q'").first()).toEqual({
      status: "done",
      part_n: 4,
    });
  });
});
