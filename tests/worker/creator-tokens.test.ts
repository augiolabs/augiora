import { describe, expect, test } from "vitest";
import { authenticate, createToken } from "../../worker/auth";
import { handleCreator } from "../../worker/creator-api";
import type { Env } from "../../worker/env";
import { makeEnv } from "./helpers";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const call = (env: Env, req: Request, now = NOW) => handleCreator(req, env, { now: () => now });
type Scopes = ("read" | "publish" | "voice" | "tokens")[];

async function creator(env: Env, id: string, handle: string, scopes: Scopes = ["read", "publish", "tokens"]) {
  await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES (?, ?, ?)").bind(id, handle, handle).run();
  return createToken(env.DB, {
    creatorId: id,
    description: "first",
    scopes,
    expiresAt: new Date(NOW.getTime() + 30 * 86_400_000),
  });
}
const api = (token: string, method: string, path: string, body?: unknown) =>
  new Request(`https://x.test/api/creator${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const works = async (env: Env, token: string, now = NOW) =>
  (await authenticate(
    new Request("https://x.test/", { headers: { authorization: `Bearer ${token}` } }),
    env.DB,
    now,
  )) !== null;

describe("token management", () => {
  test("creating a token returns it once and it authenticates with exactly the requested scopes", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    const res = await call(env, api(first.token, "POST", "/tokens", { description: "ci", scopes: ["read"], days: 30 }));
    expect(res.status).toBe(200);
    const made = (await res.json()) as { id: string; token: string };
    expect(made.token).toMatch(/^augio_[0-9a-f]{16}_[0-9a-f]{64}$/);
    const p = await authenticate(
      new Request("https://x.test/", { headers: { authorization: `Bearer ${made.token}` } }),
      env.DB,
      NOW,
    );
    expect(p).toMatchObject({ creatorId: "c1", scopes: ["read"], tokenId: made.id });
    expect(await works(env, made.token, new Date(NOW.getTime() + 31 * 86_400_000))).toBe(false);
    const row = env.DB as unknown as { raw: import("node:sqlite").DatabaseSync };
    expect(
      (row.raw.prepare("SELECT created_by FROM api_tokens WHERE id = ?").get(made.id) as { created_by: string })
        .created_by,
    ).toBe(first.id);
  });

  test("the list shows ids, scopes, expiry, pause and last use, never a secret or hash", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    const res = await call(env, api(first.token, "GET", "/tokens"));
    const body = await res.text();
    expect(res.status).toBe(200);
    const list = JSON.parse(body) as {
      id: string;
      description: string;
      scopes: string[];
      expires_at: string | null;
      paused: number | boolean;
      last_used_at: string | null;
    }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: first.id, description: "first", scopes: ["read", "publish", "tokens"] });
    expect(list[0]!.last_used_at).toBe(NOW.toISOString());
    const secret = first.token.split("_")[2]!;
    expect(body).not.toContain(secret);
    expect(body).not.toMatch(/secret|hash/i);
  });

  test("a scope the caller lacks is refused with 403, an unknown scope or bad numbers with 400", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti", ["read", "tokens"]);
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "x", scopes: ["publish"], days: 30 })))
        .status,
    ).toBe(403);
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "x", scopes: ["root"], days: 30 }))).status,
    ).toBe(400);
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "x", scopes: [], days: 30 }))).status,
    ).toBe(400);
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "x", scopes: ["read"], days: 0 }))).status,
    ).toBe(400);
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "x".repeat(81), scopes: ["read"], days: 5 })))
        .status,
    ).toBe(400);
    expect((await call(env, api(first.token, "POST", "/tokens", "nope"))).status).toBe(400);
    const dflt = await call(
      env,
      api(first.token, "POST", "/tokens", { description: "default days", scopes: ["read"] }),
    );
    expect(dflt.status).toBe(200);
  });

  test("a creator cannot hold more than 50 tokens", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    for (let i = 0; i < 49; i++)
      await createToken(env.DB, { creatorId: "c1", description: `t${i}`, scopes: ["read"], expiresAt: null });
    expect(
      (await call(env, api(first.token, "POST", "/tokens", { description: "one too many", scopes: ["read"], days: 5 })))
        .status,
    ).toBe(409);
  });

  test("rolling keeps the id, stops the old token and returns a new one", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    const other = await createToken(env.DB, {
      creatorId: "c1",
      description: "laptop",
      scopes: ["read"],
      expiresAt: null,
    });
    const res = await call(env, api(first.token, "POST", `/tokens/${other.id}/roll`));
    expect(res.status).toBe(200);
    const rolled = (await res.json()) as { id: string; token: string };
    expect(rolled.id).toBe(other.id);
    expect(rolled.token).not.toBe(other.token);
    expect(await works(env, other.token)).toBe(false);
    expect(await works(env, rolled.token)).toBe(true);
  });

  test("pause makes a token unauthorised until resume; delete is permanent", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    const t = await createToken(env.DB, { creatorId: "c1", description: "laptop", scopes: ["read"], expiresAt: null });
    expect((await call(env, api(first.token, "POST", `/tokens/${t.id}/pause`))).status).toBe(200);
    expect(await works(env, t.token)).toBe(false);
    const withPause = (await (await call(env, api(first.token, "GET", "/tokens"))).json()) as {
      id: string;
      paused: number | boolean;
    }[];
    expect(Boolean(withPause.find((x) => x.id === t.id)!.paused)).toBe(true);
    expect((await call(env, api(first.token, "POST", `/tokens/${t.id}/resume`))).status).toBe(200);
    expect(await works(env, t.token)).toBe(true);
    expect((await call(env, api(first.token, "DELETE", `/tokens/${t.id}`))).status).toBe(200);
    expect(await works(env, t.token)).toBe(false);
    expect((await call(env, api(first.token, "DELETE", `/tokens/${t.id}`))).status).toBe(404);
  });

  test("another creator's tokens answer 404 on roll, pause, resume and delete, and never appear in the list", async () => {
    const { env } = makeEnv();
    const mine = await creator(env, "c1", "fuszti");
    const theirs = await creator(env, "c2", "cubix");
    for (const [m, p] of [
      ["POST", "roll"],
      ["POST", "pause"],
      ["POST", "resume"],
      ["DELETE", ""],
    ] as const) {
      const res = await call(env, api(mine.token, m, p ? `/tokens/${theirs.id}/${p}` : `/tokens/${theirs.id}`));
      expect([m, p, res.status]).toEqual([m, p, 404]);
    }
    expect(await works(env, theirs.token)).toBe(true);
    const list = (await (await call(env, api(mine.token, "GET", "/tokens"))).json()) as { id: string }[];
    expect(list.map((x) => x.id)).toEqual([mine.id]);
    expect((await call(env, api(mine.token, "DELETE", "/tokens/not-a-token-id"))).status).toBe(404);
  });

  test("a token without the tokens scope cannot touch token routes", async () => {
    const { env } = makeEnv();
    await creator(env, "c1", "fuszti");
    const ro = await createToken(env.DB, {
      creatorId: "c1",
      description: "ro",
      scopes: ["read", "publish"],
      expiresAt: null,
    });
    for (const [m, p] of [
      ["GET", "/tokens"],
      ["POST", "/tokens"],
      ["POST", `/tokens/${ro.id}/roll`],
      ["POST", `/tokens/${ro.id}/pause`],
      ["DELETE", `/tokens/${ro.id}`],
    ] as const) {
      expect([
        m,
        p,
        (
          await call(
            env,
            api(
              ro.token,
              m,
              p,
              m === "POST" && p === "/tokens" ? { description: "x", scopes: ["read"], days: 3 } : undefined,
            ),
          )
        ).status,
      ]).toEqual([m, p, 403]);
    }
    expect(await works(env, ro.token)).toBe(true);
  });
});

describe("a token cannot reach past its own level", () => {
  test("a tokens-only token cannot roll or resume a token with scopes it lacks, and the target keeps working", async () => {
    const { env } = makeEnv();
    await creator(env, "c1", "fuszti");
    const helper = await createToken(env.DB, {
      creatorId: "c1",
      description: "assistant",
      scopes: ["read", "tokens"],
      expiresAt: null,
    });
    const strong = await createToken(env.DB, {
      creatorId: "c1",
      description: "publisher",
      scopes: ["publish", "voice"],
      expiresAt: null,
    });
    const weak = await createToken(env.DB, {
      creatorId: "c1",
      description: "reader",
      scopes: ["read"],
      expiresAt: null,
    });
    expect((await call(env, api(helper.token, "POST", `/tokens/${strong.id}/roll`))).status).toBe(403);
    expect(await works(env, strong.token)).toBe(true); // the old secret still works: nothing was rolled
    await call(env, api(helper.token, "POST", `/tokens/${strong.id}/pause`)); // pausing only lowers power
    expect(await works(env, strong.token)).toBe(false);
    expect((await call(env, api(helper.token, "POST", `/tokens/${strong.id}/resume`))).status).toBe(403);
    expect(await works(env, strong.token)).toBe(false);
    // a token with equal or lower scopes is fine to manage
    expect((await call(env, api(helper.token, "POST", `/tokens/${weak.id}/roll`))).status).toBe(200);
    expect((await call(env, api(helper.token, "POST", `/tokens/${weak.id}/pause`))).status).toBe(200);
    expect((await call(env, api(helper.token, "POST", `/tokens/${weak.id}/resume`))).status).toBe(200);
  });

  test("a child token never outlives the token that made it", async () => {
    const { env } = makeEnv();
    await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES ('c1', 'fuszti', 'F')").run();
    const parent = await createToken(env.DB, {
      creatorId: "c1",
      description: "short",
      scopes: ["read", "tokens"],
      expiresAt: new Date(NOW.getTime() + 2 * 86_400_000),
    });
    const long = (await (
      await call(env, api(parent.token, "POST", "/tokens", { description: "greedy", scopes: ["read"], days: 3650 }))
    ).json()) as { id: string };
    const short = (await (
      await call(env, api(parent.token, "POST", "/tokens", { description: "modest", scopes: ["read"], days: 1 }))
    ).json()) as { id: string };
    const expiry = (id: string) =>
      (env.DB as unknown as { raw: import("node:sqlite").DatabaseSync }).raw
        .prepare("SELECT expires_at FROM api_tokens WHERE id = ?")
        .get(id) as { expires_at: string };
    expect(expiry(long.id).expires_at).toBe(new Date(NOW.getTime() + 2 * 86_400_000).toISOString());
    expect(expiry(short.id).expires_at).toBe(new Date(NOW.getTime() + 86_400_000).toISOString());
    // a parent that never expires hands out what is asked
    const forever = await createToken(env.DB, {
      creatorId: "c1",
      description: "forever",
      scopes: ["read", "tokens"],
      expiresAt: null,
    });
    const child = (await (
      await call(env, api(forever.token, "POST", "/tokens", { description: "x", scopes: ["read"], days: 400 }))
    ).json()) as { id: string };
    expect(expiry(child.id).expires_at).toBe(new Date(NOW.getTime() + 400 * 86_400_000).toISOString());
  });
});

describe("reading questions", () => {
  async function ask(env: Env, augioId: string, session: string, text: string, at: string, version: number | null = 1) {
    await env.DB.prepare(
      "INSERT INTO questions (id, text, part, second, augio_id, session_id, version, created_at) VALUES (?, ?, 1, 0, ?, ?, ?, ?)",
    )
      .bind(`q-${text}`, text, augioId, session, version, at)
      .run();
  }
  async function augio(env: Env, id: string, creatorId: string, slug: string) {
    await env.DB.prepare("INSERT INTO augios (id, creator_id, slug) VALUES (?, ?, ?)").bind(id, creatorId, slug).run();
  }

  test("lists the creator's own questions, newest first, with a stable anonymised label and no session id", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    await augio(env, "g1", "c1", "intro");
    const s1 = "a".repeat(32);
    const s2 = "b".repeat(32);
    await ask(env, "g1", s1, "first", "2026-11-20T09:00:00.000Z");
    await ask(env, "g1", s2, "second", "2026-11-20T09:05:00.000Z");
    await ask(env, "g1", s1, "third", "2026-11-20T09:10:00.000Z");
    const res = await call(env, api(first.token, "GET", "/augios/intro/questions"));
    const body = await res.text();
    expect(res.status).toBe(200);
    const list = JSON.parse(body) as { text: string; status: string; at: string; label: string }[];
    expect(list.map((q) => q.text)).toEqual(["third", "second", "first"]);
    expect(list[0]).toMatchObject({ status: "pending", at: "2026-11-20T09:10:00.000Z" });
    expect(list[0]!.label).toMatch(/^[0-9a-f]{8}$/);
    expect(list[0]!.label).toBe(list[2]!.label);
    expect(list[0]!.label).not.toBe(list[1]!.label);
    expect(body).not.toContain(s1);
    expect(body).not.toContain(s2);
    expect(Object.keys(list[0]!).sort()).toEqual(["at", "label", "status", "text"]);
  });

  test("the same session gets a different label on another augio, and at most 200 come back", async () => {
    const { env } = makeEnv();
    const first = await creator(env, "c1", "fuszti");
    await augio(env, "g1", "c1", "intro");
    await augio(env, "g2", "c1", "other");
    const s = "c".repeat(32);
    await ask(env, "g1", s, "one", "2026-11-20T09:00:00.000Z");
    await ask(env, "g2", s, "two", "2026-11-20T09:00:00.000Z");
    const a = (
      (await (await call(env, api(first.token, "GET", "/augios/intro/questions"))).json()) as { label: string }[]
    )[0]!.label;
    const b = (
      (await (await call(env, api(first.token, "GET", "/augios/other/questions"))).json()) as { label: string }[]
    )[0]!.label;
    expect(a).not.toBe(b);
    for (let i = 0; i < 205; i++)
      await ask(
        env,
        "g1",
        s,
        `bulk-${i}`,
        `2026-11-20T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      );
    expect(
      ((await (await call(env, api(first.token, "GET", "/augios/intro/questions"))).json()) as unknown[]).length,
    ).toBe(200);
  });

  test("another creator's slug is 404, and a token without read cannot read", async () => {
    const { env } = makeEnv();
    const mine = await creator(env, "c1", "fuszti");
    await creator(env, "c2", "cubix");
    await augio(env, "g2", "c2", "secret-one");
    await ask(env, "g2", "d".repeat(32), "private", "2026-11-20T09:00:00.000Z");
    expect((await call(env, api(mine.token, "GET", "/augios/secret-one/questions"))).status).toBe(404);
    expect((await call(env, api(mine.token, "GET", "/augios/A_B/questions"))).status).toBe(400);
    const pub = await createToken(env.DB, {
      creatorId: "c1",
      description: "pub",
      scopes: ["publish"],
      expiresAt: null,
    });
    await augio(env, "g1", "c1", "intro");
    expect((await call(env, api(pub.token, "GET", "/augios/intro/questions"))).status).toBe(403);
  });
});
