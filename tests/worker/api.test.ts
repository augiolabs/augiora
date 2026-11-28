import { describe, expect, it } from "vitest";
import { handle } from "../../worker/api";
import { MAX_AUDIO_BYTES } from "../../worker/limits";
import { verifyTurnstile, TEST_SECRET_PASS } from "../../worker/turnstile";
import { FakeStt, WorkersAiStt } from "../../worker/stt";
import { askReq, badTurnstile, makeEnv, okTurnstile } from "./helpers";

const deps = { fetch: okTurnstile, now: () => new Date("2026-10-31T12:00:00Z"), stt: new FakeStt() };
const counts = async (db: D1Database) =>
  (await db.prepare("SELECT COALESCE(SUM(count),0) AS s FROM daily_counts").first<{ s: number }>())!.s;

describe("POST /api/ask", () => {
  it("accepts text, queues a Workflow with the question id and stores the context", async () => {
    const { env, db, created } = makeEnv();
    const res = await handle(askReq({ text: " What is it? " }), env, deps);
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(created).toEqual([{ id, params: { id } }]);
    const q = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first<Record<string, unknown>>();
    expect(q).toMatchObject({ text: "What is it?", part: 1, second: 4.5, status: "pending" });
  });

  it("rejects empty and over-2000-character text with 400 and spends nothing", async () => {
    const { env, db } = makeEnv();
    for (const text of ["", "   ", "x".repeat(2001), 5, undefined]) {
      expect((await handle(askReq({ text }), env, deps)).status).toBe(400);
    }
    expect((await handle(askReq("not json"), env, deps)).status).toBe(400);
    expect((await handle(askReq({ text: "x".repeat(2000) }), env, deps)).status).toBe(202);
    expect(await counts(db)).toBe(2);
  });

  it("rejects missing or malformed context headers", async () => {
    const { env } = makeEnv();
    expect((await handle(askReq({ text: "q" }, { "x-agu-part": "zero" }), env, deps)).status).toBe(400);
    expect((await handle(askReq({ text: "q" }, { "x-agu-second": "-3" }), env, deps)).status).toBe(400);
  });

  it("answers 403 on a failed Turnstile check and spends no count", async () => {
    const { env, db, created } = makeEnv();
    expect((await handle(askReq({ text: "q" }), env, { ...deps, fetch: badTurnstile })).status).toBe(403);
    expect((await handle(askReq({ text: "q" }, { "x-turnstile-token": "" }), env, deps)).status).toBe(403);
    expect(await counts(db)).toBe(0);
    expect(created).toHaveLength(0);
  });

  it("answers 429 back_tomorrow on the fourth question of a visitor, and /api/feed still works", async () => {
    const { env } = makeEnv({ VISITOR_DAILY_LIMIT: "3", GLOBAL_DAILY_LIMIT: "13" });
    for (let i = 0; i < 3; i++) expect((await handle(askReq({ text: "q" }), env, deps)).status).toBe(202);
    const res = await handle(askReq({ text: "q" }), env, deps);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "back_tomorrow" });
    expect((await handle(askReq({ text: "q" }, {}, "5.5.5.5"), env, deps)).status).toBe(202);
    const feed = await handle(new Request("https://x.test/api/feed"), env, deps);
    expect(feed.status).toBe(200);
  });

  it("answers 429 at the global cap, never above it under concurrency", async () => {
    const { env, db } = makeEnv({ GLOBAL_DAILY_LIMIT: "4" });
    const rs = await Promise.all(
      Array.from({ length: 15 }, (_, i) => handle(askReq({ text: "q" }, {}, `10.0.0.${i}`), env, deps)),
    );
    expect(rs.filter((r) => r.status === 202)).toHaveLength(4);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(11);
    const g = await db.prepare("SELECT count FROM daily_counts WHERE scope = 'global'").first<{ count: number }>();
    expect(g!.count).toBe(4);
  });

  it("resets by UTC day and stores no raw IP", async () => {
    const { env, db } = makeEnv({ VISITOR_DAILY_LIMIT: "1" });
    expect((await handle(askReq({ text: "q" }, {}, "7.7.7.7"), env, deps)).status).toBe(202);
    expect((await handle(askReq({ text: "q" }, {}, "7.7.7.7"), env, deps)).status).toBe(429);
    const next = { ...deps, now: () => new Date("2026-11-01T00:00:01Z") };
    expect((await handle(askReq({ text: "q" }, {}, "7.7.7.7"), env, next)).status).toBe(202);
    const dump =
      JSON.stringify((db as any).raw.prepare("SELECT * FROM daily_counts").all()) +
      JSON.stringify((db as any).raw.prepare("SELECT * FROM questions").all());
    expect(dump).not.toContain("7.7.7.7");
  });

  it("returns the count when the Workflow cannot be started", async () => {
    const { env, db } = makeEnv();
    (env.WORKFLOW as any).create = async () => {
      throw new Error("down");
    };
    expect((await handle(askReq({ text: "q" }), env, deps)).status).toBe(500);
    expect(await counts(db)).toBe(0);
  });

  it("is unavailable without fakes when no real voice is configured", async () => {
    const { env } = makeEnv({ USE_FAKES: "false" });
    expect((await handle(askReq({ text: "q" }), env, deps)).status).toBe(503);
  });

  it("is unavailable when the agu's curated content cannot be resolved, before any quota is spent", async () => {
    const { env, db, created } = makeEnv({ AGU_SLUG: "nope" });
    expect((await handle(askReq({ text: "q" }), env, deps)).status).toBe(503);
    expect(await counts(db)).toBe(0);
    expect(created).toHaveLength(0);
  });

  const audioReq = (bytes: number | Uint8Array, headers: Record<string, string> = {}) =>
    new Request("https://x.test/api/ask", {
      method: "POST",
      headers: {
        "content-type": "audio/webm",
        "x-agu-part": "2",
        "x-agu-second": "1",
        "x-turnstile-token": "t",
        "cf-connecting-ip": "2.2.2.2",
        ...headers,
      },
      body: typeof bytes === "number" ? new Uint8Array(bytes).fill(1) : bytes,
    });

  it("transcribes audio through the provider and applies the same text rules", async () => {
    const { env, db } = makeEnv();
    const res = await handle(audioReq(100), env, deps);
    expect(res.status).toBe(202);
    const q = await db.prepare("SELECT text FROM questions").first<{ text: string }>();
    expect(q!.text).toBe(FakeStt.TEXT);

    const long = { ...deps, stt: { transcribe: async () => "y".repeat(2001) } };
    expect((await handle(audioReq(100), env, long)).status).toBe(400);
    const empty = { ...deps, stt: { transcribe: async () => "  " } };
    expect((await handle(audioReq(100), env, empty)).status).toBe(400);
    expect(await counts(db)).toBe(2); // the two rejected transcripts gave their counts back
  });

  it("a Whisper noise transcript ('Thank you.') is no question and spends no count", async () => {
    const { env } = makeEnv({ VISITOR_DAILY_LIMIT: "1" });
    const ai = { run: async () => ({ text: "Thank you." }) } as unknown as Ai;
    const noisy = { ...deps, stt: new WorkersAiStt(ai) };
    expect((await handle(audioReq(100), env, noisy)).status).toBe(400);
    expect((await handle(audioReq(100), env, deps)).status).toBe(202);
  });

  it("rejects audio over 10 MB and empty audio, before any count", async () => {
    const { env, db } = makeEnv();
    expect((await handle(audioReq(MAX_AUDIO_BYTES + 1), env, deps)).status).toBe(400);
    expect((await handle(audioReq(0), env, deps)).status).toBe(400);
    expect((await handle(audioReq(MAX_AUDIO_BYTES), env, deps)).status).toBe(202);
    expect(await counts(db)).toBe(2);
  });
});

describe("GET routes", () => {
  it("serves main parts then follow-ups in order, with a version", async () => {
    const { env, db } = makeEnv();
    await db
      .prepare("INSERT INTO parts (n, question_id, json) VALUES (4, 'q', ?)")
      .bind(JSON.stringify({ n: 4, title: "F" }))
      .run();
    const body = (await (await handle(new Request("https://x.test/api/feed"), env, deps)).json()) as {
      parts: { n: number }[];
      version: number;
    };
    expect(body.parts.map((p) => p.n)).toEqual([1, 2, 3, 4]);
    expect(body.version).toBe(4);
  });

  it("reports question status, with the refusal message", async () => {
    const { env, db } = makeEnv();
    await db
      .prepare(
        "INSERT INTO questions (id, status, text, part, second, refusal) VALUES ('r1','refused','q',1,0,'Not here.')",
      )
      .run();
    await db
      .prepare("INSERT INTO questions (id, status, text, part, second, part_n) VALUES ('d1','done','q',1,0,4)")
      .run();
    const get = async (id: string) => handle(new Request(`https://x.test/api/ask/${id}`), env, deps);
    expect(await (await get("r1")).json()).toEqual({ id: "r1", status: "refused", message: "Not here." });
    expect(await (await get("d1")).json()).toEqual({ id: "d1", status: "done", part: 4 });
    expect((await get("nope")).status).toBe(404);
  });

  it("serves R2 audio, with ranges", async () => {
    const { env, r2 } = makeEnv();
    const id = "11111111-1111-1111-1111-111111111111";
    await r2.put(`followups/${id}.wav`, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), {
      httpMetadata: { contentType: "audio/wav" },
    });
    const full = await handle(new Request(`https://x.test/api/audio/${id}.wav`), env, deps);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("audio/wav");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    const part = await handle(
      new Request(`https://x.test/api/audio/${id}.wav`, { headers: { range: "bytes=2-4" } }),
      env,
      deps,
    );
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-4/8");
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([2, 3, 4]);
    expect((await handle(new Request("https://x.test/api/audio/../secret"), env, deps)).status).toBe(404);
  });
});

describe("verifyTurnstile", () => {
  it("posts the documented test secret under fakes, and fails closed", async () => {
    const { env } = makeEnv();
    let sent = "";
    const stub: typeof fetch = async (_u, init) => {
      sent = String(init!.body);
      return Response.json({ success: true });
    };
    expect(await verifyTurnstile("tok", "1.1.1.1", env, stub)).toBe(true);
    expect(sent).toContain(`secret=${TEST_SECRET_PASS}`);
    expect(await verifyTurnstile("tok", "1.1.1.1", makeEnv({ USE_FAKES: "false" }).env, stub)).toBe(false);
    expect(
      await verifyTurnstile("tok", "1.1.1.1", env, async () => {
        throw new Error("net");
      }),
    ).toBe(false);
    expect(await verifyTurnstile("tok", "1.1.1.1", env, async () => new Response("x", { status: 500 }))).toBe(false);
  });
});

describe("GET /api/config", () => {
  it("serves the public Turnstile site key, or an empty one when none is configured", async () => {
    const configured = makeEnv({ TURNSTILE_SITEKEY: "1x00000000000000000000BB" }).env;
    const res = await handle(new Request("https://x.test/api/config"), configured, deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ turnstileSiteKey: "1x00000000000000000000BB" });
    expect(await (await handle(new Request("https://x.test/api/config"), makeEnv().env, deps)).json()).toEqual({
      turnstileSiteKey: "",
    });
  });

  it("answers GET only", async () => {
    expect(
      (await handle(new Request("https://x.test/api/config", { method: "POST" }), makeEnv().env, deps)).status,
    ).toBe(404);
  });
});
