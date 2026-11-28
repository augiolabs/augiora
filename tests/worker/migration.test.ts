import { describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { makeD1 } from "./d1";

const files = () =>
  readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
const sql = (f: string) => readFileSync(`migrations/${f}`, "utf8");

function db() {
  return makeD1().raw;
}

const creator = (d: DatabaseSync, id: string, handle: string) =>
  d.prepare("INSERT INTO creators (id, handle, name) VALUES (?, ?, 'N')").run(id, handle);
const augio = (d: DatabaseSync, id: string, creatorId: string, slug: string) =>
  d.prepare("INSERT INTO augios (id, creator_id, slug) VALUES (?, ?, ?)").run(id, creatorId, slug);

describe("migration 0002", () => {
  test("a second creator with the same handle is refused", () => {
    const d = db();
    creator(d, "c1", "fuszti");
    expect(() => creator(d, "c2", "fuszti")).toThrow();
  });

  test("two creators may both have slug intro, one creator may not have it twice", () => {
    const d = db();
    creator(d, "c1", "a1");
    creator(d, "c2", "b2");
    augio(d, "g1", "c1", "intro");
    augio(d, "g2", "c2", "intro");
    expect(() => augio(d, "g3", "c1", "intro")).toThrow();
  });

  test("parts are numbered per augio and session, and a legacy insert without them still works", () => {
    const d = db();
    const ins = (aug: string, ses: string, n: number, q: string) =>
      d
        .prepare("INSERT INTO parts (augio_id, session_id, n, question_id, json) VALUES (?, ?, ?, ?, '{}')")
        .run(aug, ses, n, q);
    ins("a1", "s1", 1, "q1");
    ins("a1", "s2", 1, "q2");
    expect(() => ins("a1", "s1", 1, "q3")).toThrow();
    d.prepare("INSERT INTO parts (n, question_id, json) VALUES (1, 'legacy', '{}')").run();
    const row = d.prepare("SELECT augio_id, session_id FROM parts WHERE question_id = 'legacy'").get() as {
      augio_id: string;
      session_id: string;
    };
    expect(row).toEqual({ augio_id: "", session_id: "" });
  });

  test("questions carry augio, session and version", () => {
    const d = db();
    const cols = (d.prepare("PRAGMA table_info(questions)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["augio_id", "session_id", "version"]));
    d.prepare("INSERT INTO questions (id, text, part, second) VALUES ('q', 't', 1, 0)").run();
    const q = d.prepare("SELECT augio_id, session_id, version FROM questions").get() as Record<string, unknown>;
    expect(q).toEqual({ augio_id: "", session_id: "", version: null });
  });

  test("migrating a database that already holds a part keeps it", () => {
    const d = new DatabaseSync(":memory:");
    const [first, ...rest] = files();
    d.exec(sql(first!));
    d.prepare("INSERT INTO parts (n, question_id, json) VALUES (7, 'old', '{\"n\":7}')").run();
    for (const f of rest) d.exec(sql(f));
    const row = d.prepare("SELECT n, json, augio_id, session_id FROM parts WHERE question_id = 'old'").get() as Record<
      string,
      unknown
    >;
    expect(row).toEqual({ n: 7, json: '{"n":7}', augio_id: "", session_id: "" });
  });

  test("token, version and spend tables exist with their constraints", () => {
    const d = db();
    creator(d, "c1", "h1");
    augio(d, "g1", "c1", "intro");
    d.prepare(
      "INSERT INTO api_tokens (id, creator_id, secret_hash, scopes) VALUES ('t1', 'c1', 'h', '[\"read\"]')",
    ).run();
    d.prepare("INSERT INTO augio_versions (augio_id, version) VALUES ('g1', 1)").run();
    expect(() => d.prepare("INSERT INTO augio_versions (augio_id, version) VALUES ('g1', 1)").run()).toThrow();
    expect(() =>
      d.prepare("INSERT INTO augio_versions (augio_id, version, status) VALUES ('g1', 2, 'weird')").run(),
    ).toThrow();
    expect(() =>
      d.prepare("INSERT INTO augios (id, creator_id, slug, status) VALUES ('g2', 'c1', 'x', 'weird')").run(),
    ).toThrow();
    expect(() =>
      d.prepare("INSERT INTO creators (id, handle, name, status) VALUES ('c9', 'zz', 'N', 'weird')").run(),
    ).toThrow();
    d.prepare("INSERT INTO spend_log (creator_id, kind, units, usd_estimate) VALUES ('c1', 'tts', 120, 0.02)").run();
    const t = d.prepare("SELECT paused, expires_at, last_used_at FROM api_tokens").get() as Record<string, unknown>;
    expect(t).toEqual({ paused: 0, expires_at: null, last_used_at: null });
  });
});
