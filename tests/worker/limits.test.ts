import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  augioLimitsFrom,
  limitsFrom,
  release,
  releaseMany,
  reserve,
  reserveMany,
  utcDay,
  visitorKey,
} from "../../worker/limits";
import { makeEnv } from "./helpers";

const lim = { global: 5, visitor: 3 };

describe("limits", () => {
  it("defaults to 3 a day overall and 2 per visitor (ElevenLabs Creator quota), with env overrides", () => {
    expect(limitsFrom(makeEnv().env)).toEqual({ global: 3, visitor: 2 });
    expect(limitsFrom(makeEnv({ GLOBAL_DAILY_LIMIT: "7", VISITOR_DAILY_LIMIT: "2" }).env)).toEqual({
      global: 7,
      visitor: 2,
    });
  });

  it("wrangler.jsonc sets the same limits as vars", () => {
    const cfg = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, ""));
    expect(cfg.vars).toMatchObject({ GLOBAL_DAILY_LIMIT: "3", VISITOR_DAILY_LIMIT: "2" });
  });

  it("concurrent reservations never exceed the global cap", async () => {
    const { db } = makeEnv();
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => reserve(db, "2026-10-31", `v:${i}`, lim)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    const row = await db.prepare("SELECT count FROM daily_counts WHERE scope = 'global'").first<{ count: number }>();
    expect(row!.count).toBe(5);
  });

  it("blocks the fourth question of a visitor, and a global refusal gives the visitor count back", async () => {
    const { db } = makeEnv();
    for (let i = 0; i < 3; i++) expect((await reserve(db, "d", "v:a", lim)).ok).toBe(true);
    expect(await reserve(db, "d", "v:a", lim)).toEqual({ ok: false, reason: "visitor" });
    for (let i = 0; i < 2; i++) await reserve(db, "d", `v:o${i}`, lim);
    expect(await reserve(db, "d", "v:b", lim)).toEqual({ ok: false, reason: "global" });
    const b = await db.prepare("SELECT count FROM daily_counts WHERE scope = 'v:b'").first<{ count: number }>();
    expect(b!.count).toBe(0);
  });

  it("release returns both counts", async () => {
    const { db } = makeEnv();
    await reserve(db, "d", "v:a", lim);
    await release(db, "d", "v:a");
    const rows = await db.prepare("SELECT SUM(count) AS s FROM daily_counts").first<{ s: number }>();
    expect(rows!.s).toBe(0);
  });

  it("counts reset by UTC day", async () => {
    const { db } = makeEnv();
    for (let i = 0; i < 3; i++) await reserve(db, "2026-10-31", "v:a", lim);
    expect((await reserve(db, "2026-10-31", "v:a", lim)).ok).toBe(false);
    expect((await reserve(db, "2026-11-01", "v:a", lim)).ok).toBe(true);
    expect(utcDay(new Date("2026-10-31T23:59:59Z"))).toBe("2026-10-31");
    expect(utcDay(new Date("2026-11-01T00:00:00Z"))).toBe("2026-11-01");
  });

  it("visitor key is an HMAC of IP and day: stable, daily-rotating, without the raw IP", async () => {
    const { env } = makeEnv({ RATE_SECRET: "s1" });
    const a = await visitorKey(env, "9.9.9.9", "2026-10-31");
    expect(await visitorKey(env, "9.9.9.9", "2026-10-31")).toBe(a);
    expect(await visitorKey(env, "9.9.9.9", "2026-11-01")).not.toBe(a);
    expect(await visitorKey(env, "9.9.9.8", "2026-10-31")).not.toBe(a);
    expect(await visitorKey({ ...env, RATE_SECRET: "s2" }, "9.9.9.9", "2026-10-31")).not.toBe(a);
    expect(a).not.toContain("9.9.9.9");
  });

  it("has a local default secret only under USE_FAKES", async () => {
    await expect(visitorKey(makeEnv().env, "1.1.1.1", "d")).resolves.toMatch(/^v:/);
    await expect(visitorKey(makeEnv({ USE_FAKES: "false" }).env, "1.1.1.1", "d")).rejects.toThrow();
  });
});

describe("reserveMany", () => {
  const count = async (db: D1Database, scope: string) =>
    (await db.prepare("SELECT count FROM daily_counts WHERE scope = ?").bind(scope).first<{ count: number }>())
      ?.count ?? 0;

  it("spends every scope or none: a refusal names the scope and gives back what it took", async () => {
    const { db } = makeEnv();
    const scopes = (a: number, b: number, c: number) => [
      { scope: "v:a", limit: a },
      { scope: "sess:s", limit: b },
      { scope: "aug:g", limit: c },
    ];
    expect(await reserveMany(db, "d", scopes(2, 2, 1))).toEqual({ ok: true });
    expect(await reserveMany(db, "d", scopes(2, 2, 1))).toEqual({ ok: false, scope: "aug:g" });
    expect([await count(db, "v:a"), await count(db, "sess:s"), await count(db, "aug:g")]).toEqual([1, 1, 1]);
    expect(
      await reserveMany(db, "d", [
        { scope: "v:a", limit: 1 },
        { scope: "x", limit: 5 },
      ]),
    ).toEqual({ ok: false, scope: "v:a" });
    expect(await count(db, "x")).toBe(0);
  });

  it("a zero limit refuses at once, and concurrent callers never pass the cap", async () => {
    const { db } = makeEnv();
    expect(await reserveMany(db, "d", [{ scope: "z", limit: 0 }])).toEqual({ ok: false, scope: "z" });
    const out = await Promise.all(
      Array.from({ length: 30 }, () => reserveMany(db, "d", [{ scope: "shared", limit: 4 }])),
    );
    expect(out.filter((r) => r.ok)).toHaveLength(4);
    expect(await count(db, "shared")).toBe(4);
  });

  it("releaseMany gives each scope one back and never goes below zero", async () => {
    const { db } = makeEnv();
    await reserveMany(db, "d", [
      { scope: "a", limit: 3 },
      { scope: "b", limit: 3 },
    ]);
    await releaseMany(db, "d", ["a", "b", "never-taken"]);
    expect([await count(db, "a"), await count(db, "b"), await count(db, "never-taken")]).toEqual([0, 0, 0]);
  });

  it("drops counts of earlier days", async () => {
    const { db } = makeEnv();
    await reserveMany(db, "2026-10-30", [{ scope: "a", limit: 3 }]);
    await reserveMany(db, "2026-10-31", [{ scope: "a", limit: 3 }]);
    const rows = await db.prepare("SELECT day FROM daily_counts").all<{ day: string }>();
    expect(rows.results.map((r) => r.day)).toEqual(["2026-10-31"]);
  });
});

describe("augioLimitsFrom", () => {
  it("defaults to 10 a session, 30 an augio and 100 a creator, with env overrides and a fallback for junk", () => {
    expect(augioLimitsFrom(makeEnv().env)).toEqual({ session: 10, augio: 30, creator: 100 });
    expect(
      augioLimitsFrom(makeEnv({ SESSION_DAILY_LIMIT: "3", AUGIO_DAILY_LIMIT: "0", CREATOR_DAILY_LIMIT: "250" }).env),
    ).toEqual({ session: 3, augio: 0, creator: 250 });
    expect(
      augioLimitsFrom(makeEnv({ SESSION_DAILY_LIMIT: "-1", AUGIO_DAILY_LIMIT: "x", CREATOR_DAILY_LIMIT: "2.5" }).env),
    ).toEqual({ session: 10, augio: 30, creator: 100 });
  });
});
