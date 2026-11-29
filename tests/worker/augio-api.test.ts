import { describe, expect, test } from "vitest";
import { handleAugio } from "../../worker/augio-api";
import type { Env } from "../../worker/env";
import { issueSession, verifySession } from "../../worker/session";
import { badTurnstile, makeEnv, okTurnstile } from "./helpers";
import { DEFAULT_CONFIG, augioFilesFromContent, seedAugio } from "./seed";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const deps = (extra: object = {}) => ({ fetch: okTurnstile, now: () => NOW, ...extra });
const BASE = "https://x.test/api/a/fuszti/intro";

const get = (env: Env, path: string, session?: string, d = deps()) =>
  handleAugio(new Request(BASE + path, { headers: session ? { "x-agu-session": session } : {} }), env, d);

function askRequest(
  session: string | null,
  o: { ip?: string; body?: unknown; base?: string; headers?: Record<string, string> } = {},
): Request {
  return new Request((o.base ?? BASE) + "/ask", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-agu-part": "1",
      "x-agu-second": "4.5",
      "x-turnstile-token": "tok",
      "cf-connecting-ip": o.ip ?? "1.2.3.4",
      ...(session ? { "x-agu-session": session } : {}),
      ...o.headers,
    },
    body: JSON.stringify(o.body ?? { text: "What does the loop do?" }),
  });
}

async function setup(over: Partial<Env> = {}) {
  const made = makeEnv(over);
  const seeded = await seedAugio(made.env, {
    handle: "fuszti",
    slug: "intro",
    files: await augioFilesFromContent("stand-in"),
  });
  const session = (augioId = seeded.augioId) => issueSession(made.env, augioId, NOW);
  return { ...made, ...seeded, session };
}

async function followup(env: Env, o: { augioId: string; sessionId: string; qid: string; n: number; text?: string }) {
  await env.DB.prepare(
    "INSERT INTO questions (id, text, part, second, status, augio_id, session_id, version, part_n) VALUES (?, ?, 1, 0, 'done', ?, ?, 1, ?)",
  )
    .bind(o.qid, o.text ?? "q", o.augioId, o.sessionId, o.n)
    .run();
  const part = {
    n: 999,
    title: `Answer ${o.qid}`,
    kind: "followup",
    audioUrl: `/api/a/fuszti/intro/audio/${o.qid}.wav`,
    durationSec: 1,
    captions: [],
    pauses: [],
    elements: [],
  };
  await env.DB.prepare("INSERT INTO parts (augio_id, session_id, n, question_id, json) VALUES (?, ?, ?, ?, ?)")
    .bind(o.augioId, o.sessionId, o.n, o.qid, JSON.stringify(part))
    .run();
}
const sidOf = (token: string) => token.split(".")[1]!;

describe("reading an augio", () => {
  test("GET returns the config and the main thread with version media URLs", async () => {
    const { env } = await setup();
    const res = await get(env, "");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      config: Record<string, unknown>;
      parts: { n: number; audioUrl: string }[];
      photos: unknown;
    };
    expect(body.config).toEqual({ title: "Intro", language: "en", version: 1, creator: "fuszti" });
    expect(body.parts.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(body.parts[0]!.audioUrl).toBe("/m/fuszti/intro/1/audio/part-1.wav");
    expect(body.photos).toEqual({});
    const feed = (await (await get(env, "/feed")).json()) as { parts: unknown[] };
    expect(feed.parts).toHaveLength(3);
  });

  test("GET carries the augio's theme, so the page paints in the creator's look", async () => {
    const { env } = makeEnv();
    const theme = {
      colors: {
        bg: "#FBF8F3",
        ink: "#1B2A4A",
        muted: "#5B6475",
        rule: "#E3DED6",
        emphasis: "#C2410C",
        link: "#1D4ED8",
      },
      fonts: { serif: "Source Serif 4", mono: "JetBrains Mono" },
      presence: { kind: "initials", text: "AL" },
    };
    const files = await augioFilesFromContent("stand-in", { ...DEFAULT_CONFIG, theme });
    await seedAugio(env, { handle: "augiolabs", slug: "meet", files });
    const res = await handleAugio(new Request("https://x.test/api/a/augiolabs/meet"), env);
    const body = (await res.json()) as { config: { theme: unknown } };
    expect(body.config.theme).toEqual(theme);
  });

  test("an unknown or hidden augio answers 404 on every route", async () => {
    const { env, augioId } = await setup();
    const session = await issueSession(env, augioId, NOW);
    const routes: [string, string][] = [
      ["GET", ""],
      ["POST", "/session"],
      ["GET", "/feed"],
      ["POST", "/ask"],
      ["GET", "/ask/q1"],
      ["GET", "/audio/00000000-0000-4000-8000-000000000000.wav"],
    ];
    const check = async (base: string) => {
      for (const [method, path] of routes) {
        const res = await handleAugio(
          new Request(base + path, {
            method,
            headers: {
              "x-agu-session": session,
              "x-turnstile-token": "t",
              "content-type": "application/json",
              "x-agu-part": "1",
              "x-agu-second": "0",
            },
            ...(method === "POST" ? { body: '{"text":"hi"}' } : {}),
          }),
          env,
          deps(),
        );
        expect([base, method, path, res.status]).toEqual([base, method, path, 404]);
      }
    };
    await check("https://x.test/api/a/fuszti/nothing");
    await check("https://x.test/api/a/nobody/intro");
    await env.DB.prepare("UPDATE augios SET status = 'hidden' WHERE id = ?").bind(augioId).run();
    await check(BASE);
  });

  test("a malformed handle or slug is 404, not an error", async () => {
    const { env } = await setup();
    for (const p of [
      "https://x.test/api/a/Fuszti/intro",
      "https://x.test/api/a/fuszti/in%20tro",
      "https://x.test/api/a/fuszti",
      "https://x.test/api/a/fuszti/intro/nope",
    ]) {
      expect([p, (await handleAugio(new Request(p), env, deps())).status]).toEqual([p, 404]);
    }
  });
});

describe("sessions", () => {
  test("POST /session needs Turnstile and returns a token that verifies for this augio only", async () => {
    const { env, augioId } = await setup();
    const req = () =>
      new Request(BASE + "/session", {
        method: "POST",
        headers: { "x-turnstile-token": "tok", "cf-connecting-ip": "1.1.1.1" },
      });
    expect((await handleAugio(req(), env, deps({ fetch: badTurnstile }))).status).toBe(403);
    expect((await handleAugio(new Request(BASE + "/session", { method: "POST" }), env, deps())).status).toBe(403);
    const ok = await handleAugio(req(), env, deps());
    expect(ok.status).toBe(200);
    const { token } = (await ok.json()) as { token: string };
    expect(await verifySession(env, augioId, token, NOW)).not.toBeNull();
    expect(await verifySession(env, "other-augio", token, NOW)).toBeNull();
  });

  test("two sessions never see each other's follow-ups or question statuses, and the same token is useless on another augio", async () => {
    const { env, augioId, session, token } = await setup();
    const a = await session();
    const b = await session();
    await followup(env, { augioId, sessionId: sidOf(a), qid: "qa", n: 1 });
    const other = await seedAugio(env, {
      handle: "fuszti",
      slug: "second",
      files: await augioFilesFromContent("stand-in"),
      token,
    });
    const seenBy = async (s: string | undefined) =>
      ((await (await get(env, "", s)).json()) as { parts: { title: string }[] }).parts.map((p) => p.title);
    expect(await seenBy(a)).toContain("Answer qa");
    expect(await seenBy(b)).not.toContain("Answer qa");
    expect(await seenBy(undefined)).not.toContain("Answer qa");
    expect(await seenBy("s1.garbage")).not.toContain("Answer qa");
    const feedOf = async (s: string) =>
      ((await (await get(env, "/feed", s)).json()) as { parts: { title: string }[] }).parts.map((p) => p.title);
    expect(await feedOf(a)).toContain("Answer qa");
    expect(await feedOf(b)).not.toContain("Answer qa");
    expect((await get(env, "/ask/qa", a)).status).toBe(200);
    expect((await get(env, "/ask/qa", b)).status).toBe(404);
    expect((await get(env, "/ask/qa")).status).toBe(404);
    // the token of augio one does not open anything of augio two
    const res = await handleAugio(
      new Request("https://x.test/api/a/fuszti/second/ask", {
        method: "POST",
        headers: { ...Object.fromEntries(askRequest(a).headers) },
        body: '{"text":"hi"}',
      }),
      env,
      deps(),
    );
    expect(res.status).toBe(401);
    expect(other.augioId).not.toBe(augioId);
  });

  test("a follow-up is numbered after the live main thread, at read time", async () => {
    const { env, augioId, session, token } = await setup();
    const a = await session();
    await followup(env, { augioId, sessionId: sidOf(a), qid: "q1", n: 1 });
    await followup(env, { augioId, sessionId: sidOf(a), qid: "q2", n: 2 });
    const numbers = async () =>
      ((await (await get(env, "", a)).json()) as { parts: { n: number; title: string }[] }).parts.map((p) => p.n);
    expect(await numbers()).toEqual([1, 2, 3, 4, 5]);
    // a new version with one more main part: the same follow-ups move up with it
    const files = await augioFilesFromContent("stand-in");
    const thread = JSON.parse(new TextDecoder().decode(files.get("thread.json")!)) as unknown[];
    files.set("thread.json", new TextEncoder().encode(JSON.stringify([...thread, thread[0]])));
    files.set(
      "speech/part-4.json",
      new TextEncoder().encode(
        new TextDecoder().decode(files.get("speech/part-1.json")!).replace("audio/part-1.wav", "audio/part-4.wav"),
      ),
    );
    files.set("audio/part-4.wav", files.get("audio/part-1.wav")!);
    await seedAugio(env, { handle: "fuszti", slug: "intro", files, version: 2, token });
    expect(await numbers()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("asking", () => {
  test("a question without a valid session is 401 and costs nothing", async () => {
    const { env, session } = await setup();
    const other = await setup();
    for (const s of [null, "", "garbage", await other.session()]) {
      expect([s, (await handleAugio(askRequest(s), env, deps())).status]).toEqual([s, 401]);
    }
    expect(((await env.DB.prepare("SELECT COUNT(*) AS n FROM daily_counts").first()) as { n: number }).n).toBe(0);
    expect(await session()).toBeTruthy();
  });

  test("a valid session queues the question with its augio, session and version, and starts the workflow", async () => {
    const { env, augioId, session, created } = await setup();
    const s = await session();
    const res = await handleAugio(askRequest(s), env, deps());
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(created).toEqual([{ id, params: { id } }]);
    const row = (await env.DB.prepare(
      "SELECT text, part, second, status, augio_id, session_id, version FROM questions WHERE id = ?",
    )
      .bind(id)
      .first()) as Record<string, unknown>;
    expect(row).toEqual({
      text: "What does the loop do?",
      part: 1,
      second: 4.5,
      status: "pending",
      augio_id: augioId,
      session_id: sidOf(s),
      version: 1,
    });
    const status = (await (await get(env, `/ask/${id}`, s)).json()) as { id: string; status: string };
    expect(status).toMatchObject({ id, status: "pending" });
  });

  test("Turnstile, context and text are checked, and nothing is counted for a bad request", async () => {
    const { env, session } = await setup();
    const s = await session();
    const count = async () =>
      ((await env.DB.prepare("SELECT COUNT(*) AS n FROM daily_counts").first()) as { n: number }).n;
    expect((await handleAugio(askRequest(s), env, deps({ fetch: badTurnstile }))).status).toBe(403);
    expect((await handleAugio(askRequest(s, { headers: { "x-agu-part": "0" } }), env, deps())).status).toBe(400);
    expect((await handleAugio(askRequest(s, { body: { text: "   " } }), env, deps())).status).toBe(400);
    expect((await handleAugio(askRequest(s, { body: { text: "x".repeat(2001) } }), env, deps())).status).toBe(400);
    expect(await count()).toBe(0);
  });

  test("with the providers not configured the answer is 503 before any count is spent", async () => {
    const { env, session } = await setup();
    const s = await session();
    const dead = { ...env, USE_FAKES: undefined, SESSION_SECRET: "k" } as Env;
    const s2 = await issueSession(
      dead,
      (await env.DB.prepare("SELECT id FROM augios").first<{ id: string }>())!.id,
      NOW,
    );
    const res = await handleAugio(askRequest(s2), dead, deps());
    expect(res.status).toBe(503);
    expect(((await env.DB.prepare("SELECT COUNT(*) AS n FROM daily_counts").first()) as { n: number }).n).toBe(0);
    expect(s).toBeTruthy();
  });

  test("audio questions are transcribed in the augio's language", async () => {
    const { env, session } = await setup();
    const s = await session();
    let seen: { mime: string; language?: string } | null = null;
    const stt = {
      transcribe: async (_a: ArrayBuffer, mime: string, language?: string) => (
        (seen = { mime, language }), "What is a skill?"
      ),
    };
    const req = new Request(BASE + "/ask", {
      method: "POST",
      headers: {
        "content-type": "audio/webm",
        "x-agu-part": "2",
        "x-agu-second": "1",
        "x-turnstile-token": "t",
        "x-agu-session": s,
        "cf-connecting-ip": "9.9.9.9",
      },
      body: new Uint8Array(100),
    });
    const res = await handleAugio(req, env, deps({ stt }));
    expect(res.status).toBe(202);
    expect(seen).toEqual({ mime: "audio/webm", language: "en" });
    const { id } = (await res.json()) as { id: string };
    expect(
      ((await env.DB.prepare("SELECT text FROM questions WHERE id = ?").bind(id).first()) as { text: string }).text,
    ).toBe("What is a skill?");
  });
});

describe("limits", () => {
  const ask = (env: Env, s: string, ip = "1.2.3.4") => handleAugio(askRequest(s, { ip }), env, deps());
  const total = async (env: Env) =>
    ((await env.DB.prepare("SELECT SUM(count) AS n FROM daily_counts").first()) as { n: number }).n;

  test("each scope answers 429 back_tomorrow at its cap", async () => {
    // visitor
    let t = await setup({ VISITOR_DAILY_LIMIT: "1" });
    expect((await ask(t.env, await t.session())).status).toBe(202);
    let res = await ask(t.env, await t.session());
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([429, "back_tomorrow"]);
    // session
    t = await setup({ SESSION_DAILY_LIMIT: "1", VISITOR_DAILY_LIMIT: "50" });
    const s = await t.session();
    expect((await ask(t.env, s, "1.1.1.1")).status).toBe(202);
    expect((await ask(t.env, s, "2.2.2.2")).status).toBe(429);
    expect((await ask(t.env, await t.session(), "3.3.3.3")).status).toBe(202);
    // augio
    t = await setup({ AUGIO_DAILY_LIMIT: "1", VISITOR_DAILY_LIMIT: "50" });
    expect((await ask(t.env, await t.session(), "1.1.1.1")).status).toBe(202);
    expect((await ask(t.env, await t.session(), "2.2.2.2")).status).toBe(429);
    // creator: a second augio of the same creator shares the cap
    t = await setup({ CREATOR_DAILY_LIMIT: "1", VISITOR_DAILY_LIMIT: "50" });
    await seedAugio(t.env, {
      handle: "fuszti",
      slug: "second",
      files: await augioFilesFromContent("stand-in"),
      token: t.token,
    });
    const second = await issueSession(
      t.env,
      (await t.env.DB.prepare("SELECT id FROM augios WHERE slug = 'second'").first<{ id: string }>())!.id,
      NOW,
    );
    expect((await ask(t.env, await t.session(), "1.1.1.1")).status).toBe(202);
    const other = await handleAugio(
      askRequest(second, { ip: "2.2.2.2", base: "https://x.test/api/a/fuszti/second" }),
      t.env,
      deps(),
    );
    expect(other.status).toBe(429);
    // global
    t = await setup({ GLOBAL_DAILY_LIMIT: "1", VISITOR_DAILY_LIMIT: "50" });
    expect((await ask(t.env, await t.session(), "1.1.1.1")).status).toBe(202);
    expect((await ask(t.env, await t.session(), "2.2.2.2")).status).toBe(429);
  });

  test("a refusal rolls back every scope it had taken", async () => {
    const t = await setup({ CREATOR_DAILY_LIMIT: "1", VISITOR_DAILY_LIMIT: "50" });
    expect((await ask(t.env, await t.session(), "1.1.1.1")).status).toBe(202);
    const before = await total(t.env);
    expect((await ask(t.env, await t.session(), "2.2.2.2")).status).toBe(429);
    const rows = (await t.env.DB.prepare("SELECT scope, count FROM daily_counts ORDER BY scope").all()).results as {
      scope: string;
      count: number;
    }[];
    // the refused visitor, session, augio and global counts are back to what the first question left; only the first visitor is counted
    expect(rows.filter((r) => r.scope.startsWith("v:") && r.count === 1)).toHaveLength(1);
    expect(rows.filter((r) => r.count > 1)).toHaveLength(0);
    expect(await total(t.env)).toBe(before); // visitor, session, augio, creator and global: one each, nothing from the refused try
    expect(rows.find((r) => r.scope === "global")!.count).toBe(1);
  });

  test("a failed Workflow start gives the counts back and marks the question failed", async () => {
    const t = await setup({ VISITOR_DAILY_LIMIT: "50" });
    (t.env as { WORKFLOW: unknown }).WORKFLOW = {
      create: async () => {
        throw new Error("down");
      },
    };
    const s = await t.session();
    expect((await ask(t.env, s)).status).toBe(500);
    expect(((await t.env.DB.prepare("SELECT SUM(count) AS n FROM daily_counts").first()) as { n: number }).n).toBe(0);
    expect(((await t.env.DB.prepare("SELECT status FROM questions").first()) as { status: string }).status).toBe(
      "failed",
    );
  });
});

describe("follow-up audio", () => {
  test("is served by its question id with ranges and hardened headers, only through its own augio", async () => {
    const t = await setup();
    const s = await t.session();
    const qid = "11111111-2222-4333-8444-555555555555";
    await followup(t.env, { augioId: t.augioId, sessionId: sidOf(s), qid, n: 1 });
    t.r2.store.set(`augios/${t.creatorId}/intro/followups/${sidOf(s)}/${qid}.wav`, {
      body: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]),
      contentType: "audio/wav",
      customMetadata: {},
    });
    const full = await get(t.env, `/audio/${qid}.wav`);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("audio/wav");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(full.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const part = await get(t.env, `/audio/${qid}.wav`, undefined, deps());
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const ranged = await handleAugio(
      new Request(`${BASE}/audio/${qid}.wav`, { headers: { range: "bytes=2-4" } }),
      t.env,
      deps(),
    );
    expect(ranged.status).toBe(206);
    expect((await get(t.env, "/audio/99999999-2222-4333-8444-555555555555.wav")).status).toBe(404);
    expect(
      (await handleAugio(new Request(`https://x.test/api/a/cubix/intro/audio/${qid}.wav`), t.env, deps())).status,
    ).toBe(404);
  });
});
