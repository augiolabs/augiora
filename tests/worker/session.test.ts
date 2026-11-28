import { describe, expect, test } from "vitest";
import { getLiveAugio } from "../../worker/augios";
import { SESSION_TTL_SEC, issueSession, verifySession } from "../../worker/session";
import { makeEnv } from "./helpers";
import { augioFilesFromContent, seedAugio } from "./seed";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const nowSec = Math.floor(NOW.getTime() / 1000);

describe("session tokens", () => {
  test("a fresh token verifies and returns its sid; its life is 30 days", async () => {
    const { env } = makeEnv();
    const t = await issueSession(env, "aug1", NOW);
    const [tag, sid, exp] = t.split(".");
    expect(tag).toBe("s1");
    expect(sid).toMatch(/^[0-9a-f]{32}$/);
    expect(Number(exp)).toBe(nowSec + 30 * 86_400);
    expect(SESSION_TTL_SEC).toBe(30 * 86_400);
    expect(await verifySession(env, "aug1", t, NOW)).toEqual({ sid });
  });

  test("two tokens for one augio have different sids", async () => {
    const { env } = makeEnv();
    const a = await issueSession(env, "aug1", NOW);
    const b = await issueSession(env, "aug1", NOW);
    expect(a.split(".")[1]).not.toBe(b.split(".")[1]);
  });

  test("a changed character in any part, a token for another augio, and a swapped sid are refused", async () => {
    const { env } = makeEnv();
    const t = await issueSession(env, "aug1", NOW);
    const other = await issueSession(env, "aug1", NOW);
    const [tag, sid, exp, sig] = t.split(".") as [string, string, string, string];
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
    const flipSig = sig.slice(0, 4) + (sig[4] === "A" ? "B" : "A") + sig.slice(5);
    for (const bad of [
      `${tag}.${flip(sid, 3)}.${exp}.${sig}`,
      `${tag}.${sid}.${Number(exp) + 1}.${sig}`,
      `${tag}.${sid}.${exp}.${flipSig}`,
      `s2.${sid}.${exp}.${sig}`,
      `${tag}.${other.split(".")[1]}.${exp}.${sig}`,
    ]) {
      expect(await verifySession(env, "aug1", bad, NOW)).toBeNull();
    }
    expect(await verifySession(env, "aug2", t, NOW)).toBeNull();
  });

  test("a token at or after its expiry is refused, one just before is fine", async () => {
    const { env } = makeEnv();
    const t = await issueSession(env, "aug1", NOW);
    const exp = Number(t.split(".")[2]) * 1000;
    expect(await verifySession(env, "aug1", t, new Date(exp - 1000))).not.toBeNull();
    expect(await verifySession(env, "aug1", t, new Date(exp))).toBeNull();
    expect(await verifySession(env, "aug1", t, new Date(exp + 86_400_000))).toBeNull();
  });

  test("empty and malformed strings are refused", async () => {
    const { env } = makeEnv();
    for (const bad of ["", "s1.x", "s1.x.y.z", "....", "s1." + "a".repeat(32) + ".99999999999.!!!", "x".repeat(5000)]) {
      expect(await verifySession(env, "aug1", bad, NOW)).toBeNull();
    }
  });

  test("a token signed with another secret is refused", async () => {
    const a = makeEnv({ SESSION_SECRET: "one", USE_FAKES: undefined }).env;
    const b = makeEnv({ SESSION_SECRET: "two", USE_FAKES: undefined }).env;
    const t = await issueSession(a, "aug1", NOW);
    expect(await verifySession(a, "aug1", t, NOW)).not.toBeNull();
    expect(await verifySession(b, "aug1", t, NOW)).toBeNull();
  });

  test("without SESSION_SECRET it throws, unless fakes are on", async () => {
    const { env } = makeEnv({ USE_FAKES: undefined });
    await expect(issueSession(env, "aug1", NOW)).rejects.toThrow(/SESSION_SECRET/);
    await expect(verifySession(env, "aug1", `s1.${"a".repeat(32)}.99999999999.AAAA`, NOW)).rejects.toThrow(
      /SESSION_SECRET/,
    );
    const fake = makeEnv();
    await expect(issueSession(fake.env, "aug1", NOW)).resolves.toMatch(/^s1\./);
  });
});

describe("getLiveAugio", () => {
  test("returns the current version's config, and null for unknown, hidden and suspended", async () => {
    const { env } = makeEnv();
    const { token, creatorId, augioId } = await seedAugio(env, {
      handle: "fuszti",
      slug: "intro",
      files: await augioFilesFromContent("stand-in", {
        title: "Hello",
        language: "hu",
        voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
      }),
    });
    const live = await getLiveAugio(env.DB, "fuszti", "intro");
    expect(live).toMatchObject({
      id: augioId,
      creatorId,
      handle: "fuszti",
      slug: "intro",
      version: 1,
      config: { title: "Hello", language: "hu" },
    });
    expect(await getLiveAugio(env.DB, "fuszti", "other")).toBeNull();
    expect(await getLiveAugio(env.DB, "cubix", "intro")).toBeNull();
    await env.DB.prepare("UPDATE augios SET status = 'hidden' WHERE id = ?").bind(augioId).run();
    expect(await getLiveAugio(env.DB, "fuszti", "intro")).toBeNull();
    await env.DB.prepare("UPDATE augios SET status = 'live' WHERE id = ?").bind(augioId).run();
    expect(await getLiveAugio(env.DB, "fuszti", "intro")).not.toBeNull();
    await env.DB.prepare("UPDATE creators SET status = 'suspended' WHERE id = ?").bind(creatorId).run();
    expect(await getLiveAugio(env.DB, "fuszti", "intro")).toBeNull();
    expect(token).toBeTruthy();
  });

  test("an augio with no published version is not live", async () => {
    const { env } = makeEnv();
    await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES ('c1', 'fuszti', 'F')").run();
    await env.DB.prepare("INSERT INTO augios (id, creator_id, slug) VALUES ('g1', 'c1', 'draft')").run();
    expect(await getLiveAugio(env.DB, "fuszti", "draft")).toBeNull();
  });
});
