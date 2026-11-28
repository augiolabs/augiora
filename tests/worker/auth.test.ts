import { describe, expect, test } from "vitest";
import { authenticate, authorize, createToken, hashSecret, newToken, type Principal } from "../../worker/auth";
import { makeD1 } from "./d1";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const bearer = (token: string) =>
  new Request("https://x.test/api/creator/augios", { headers: { authorization: `Bearer ${token}` } });

function setup() {
  const db = makeD1();
  db.raw.prepare("INSERT INTO creators (id, handle, name) VALUES ('c1', 'fuszti', 'Fuszti')").run();
  db.raw.prepare("INSERT INTO creators (id, handle, name) VALUES ('c2', 'cubix', 'Cubix')").run();
  return db;
}
const make = (db: D1Database, o: Partial<Parameters<typeof createToken>[1]> = {}) =>
  createToken(db, {
    creatorId: "c1",
    description: "laptop",
    scopes: ["read", "publish"],
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    ...o,
  });

describe("newToken", () => {
  test("has the augio_<id>_<secret> shape with 16 and 64 hex characters", () => {
    const t = newToken();
    expect(t.token).toBe(`augio_${t.id}_${t.secret}`);
    expect(t.id).toMatch(/^[0-9a-f]{16}$/);
    expect(t.secret).toMatch(/^[0-9a-f]{64}$/);
  });
  test("two tokens never share an id or a secret", () => {
    const a = newToken();
    const b = newToken();
    expect(a.id).not.toBe(b.id);
    expect(a.secret).not.toBe(b.secret);
  });
});

describe("createToken and hashSecret", () => {
  test("stores the SHA-256 of the secret, never the secret", async () => {
    const db = setup();
    const { id, token } = await make(db);
    const secret = token.split("_")[2]!;
    const row = db.raw.prepare("SELECT secret_hash, scopes, description FROM api_tokens WHERE id = ?").get(id) as {
      secret_hash: string;
      scopes: string;
      description: string;
    };
    expect(row.secret_hash).toBe(await hashSecret(secret));
    expect(row.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.secret_hash).not.toBe(secret);
    expect(JSON.stringify(db.raw.prepare("SELECT * FROM api_tokens").all())).not.toContain(secret);
    expect(JSON.parse(row.scopes)).toEqual(["read", "publish"]);
    expect(row.description).toBe("laptop");
  });
  test("hashSecret is the known SHA-256 hex", async () => {
    expect(await hashSecret("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  test("refuses a scope that does not exist", async () => {
    const db = setup();
    await expect(make(db, { scopes: ["read", "root" as never] })).rejects.toThrow(/scope/);
  });
});

describe("authenticate", () => {
  test("a valid token returns the creator's handle and scopes", async () => {
    const db = setup();
    const { token, id } = await make(db);
    const p = await authenticate(bearer(token), db, NOW);
    expect(p).toEqual({
      creatorId: "c1",
      handle: "fuszti",
      scopes: ["read", "publish"],
      tokenId: id,
      via: "token",
      expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
    } satisfies Principal);
  });

  test("anything that is not a valid token is null", async () => {
    const db = setup();
    const { token } = await make(db);
    const wrongSecret = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
    const noHeader = new Request("https://x.test/");
    const basic = new Request("https://x.test/", { headers: { authorization: `Basic ${token}` } });
    for (const req of [
      bearer(wrongSecret),
      bearer("x"),
      bearer("augio_"),
      bearer("augio_zzzz_yyyy"),
      bearer(token + "00"),
      noHeader,
      basic,
      bearer(""),
    ]) {
      expect(await authenticate(req, db, NOW)).toBeNull();
    }
  });

  test("an expired, paused or deleted token and a suspended creator are null", async () => {
    const db = setup();
    const t = await make(db);
    expect(await authenticate(bearer(t.token), db, new Date(NOW.getTime() + 86_400_001))).toBeNull();
    expect(await authenticate(bearer(t.token), db, new Date(NOW.getTime() + 86_399_999))).not.toBeNull();

    db.raw.prepare("UPDATE api_tokens SET paused = 1 WHERE id = ?").run(t.id);
    expect(await authenticate(bearer(t.token), db, NOW)).toBeNull();
    db.raw.prepare("UPDATE api_tokens SET paused = 0 WHERE id = ?").run(t.id);
    expect(await authenticate(bearer(t.token), db, NOW)).not.toBeNull();

    db.raw.prepare("UPDATE creators SET status = 'suspended' WHERE id = 'c1'").run();
    expect(await authenticate(bearer(t.token), db, NOW)).toBeNull();
    db.raw.prepare("UPDATE creators SET status = 'active' WHERE id = 'c1'").run();

    db.raw.prepare("DELETE FROM api_tokens WHERE id = ?").run(t.id);
    expect(await authenticate(bearer(t.token), db, NOW)).toBeNull();
  });

  test("a token with no expiry works", async () => {
    const db = setup();
    const t = await make(db, { expiresAt: null });
    expect(await authenticate(bearer(t.token), db, new Date("2099-01-01T00:00:00Z"))).not.toBeNull();
  });

  test("a token id from one creator with another token's secret is null", async () => {
    const db = setup();
    const a = await make(db);
    const b = await make(db, { creatorId: "c2" });
    const mixed = `augio_${a.token.split("_")[1]}_${b.token.split("_")[2]}`;
    expect(await authenticate(bearer(mixed), db, NOW)).toBeNull();
  });

  test("last_used_at is set on first use and not rewritten within 60 seconds", async () => {
    const db = setup();
    const t = await make(db);
    const last = () =>
      (db.raw.prepare("SELECT last_used_at FROM api_tokens WHERE id = ?").get(t.id) as { last_used_at: string | null })
        .last_used_at;
    expect(last()).toBeNull();
    await authenticate(bearer(t.token), db, NOW);
    expect(last()).toBe(NOW.toISOString());
    await authenticate(bearer(t.token), db, new Date(NOW.getTime() + 30_000));
    expect(last()).toBe(NOW.toISOString());
    const later = new Date(NOW.getTime() + 61_000);
    await authenticate(bearer(t.token), db, later);
    expect(last()).toBe(later.toISOString());
  });
});

describe("authorize", () => {
  test("is true only for a scope the token has", async () => {
    const db = setup();
    const { token } = await make(db, { scopes: ["read"] });
    const p = (await authenticate(bearer(token), db, NOW))!;
    expect(authorize(p, "read")).toBe(true);
    expect(authorize(p, "publish")).toBe(false);
    expect(authorize(p, "tokens")).toBe(false);
  });
});
