import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildCreatorAdd, main } from "../../scripts/admin";
import { authenticate, hashSecret } from "../../worker/auth";
import { makeD1 } from "./d1";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const bearer = (token: string) => new Request("https://x.test/", { headers: { authorization: `Bearer ${token}` } });

describe("buildCreatorAdd", () => {
  test("SQL that creates the creator and a token authenticate accepts", async () => {
    const { sql, token } = buildCreatorAdd({
      handle: "fuszti",
      name: "Fuszti",
      scopes: ["read", "publish"],
      days: 365,
      now: NOW,
    });
    const db = makeD1();
    db.raw.exec(sql);
    const p = await authenticate(bearer(token), db, NOW);
    expect(p).toMatchObject({ handle: "fuszti", scopes: ["read", "publish"] });
    expect(await authenticate(bearer(token), db, new Date(NOW.getTime() + 365 * 86_400_000 + 1))).toBeNull();
    expect(await authenticate(bearer(token), db, new Date(NOW.getTime() + 365 * 86_400_000 - 1))).not.toBeNull();
  });

  test("the SQL holds the hash of the secret and never the secret or the token", () => {
    const { sql, token } = buildCreatorAdd({ handle: "fuszti", name: "Fuszti", scopes: ["read"], days: 30, now: NOW });
    const secret = token.split("_")[2]!;
    expect(sql).not.toContain(secret);
    expect(sql).not.toContain(token);
    expect(sql).toContain(createHash("sha256").update(secret).digest("hex"));
  });

  test("Node's hash equals the Worker's hashSecret", async () => {
    const { sql, token } = buildCreatorAdd({ handle: "fuszti", name: "Fuszti", scopes: ["read"], days: 1, now: NOW });
    expect(sql).toContain(await hashSecret(token.split("_")[2]!));
  });

  test("a quote in the name cannot break out of the SQL", () => {
    const { sql } = buildCreatorAdd({
      handle: "fuszti",
      name: "O'Brien'); DROP TABLE creators;--",
      scopes: ["read"],
      days: 1,
      now: NOW,
    });
    const db = makeD1();
    db.raw.exec(sql);
    expect((db.raw.prepare("SELECT name FROM creators").get() as { name: string }).name).toBe(
      "O'Brien'); DROP TABLE creators;--",
    );
  });

  test("a handle validHandle refuses, an unknown scope, a bad day count or an empty name throw", () => {
    const base = { handle: "fuszti", name: "N", scopes: ["read" as const], days: 365, now: NOW };
    expect(() => buildCreatorAdd({ ...base, handle: "api" })).toThrow(/handle/);
    expect(() => buildCreatorAdd({ ...base, handle: "A'; --" })).toThrow(/handle/);
    expect(() => buildCreatorAdd({ ...base, scopes: ["root" as never] })).toThrow(/scope/);
    expect(() => buildCreatorAdd({ ...base, scopes: [] })).toThrow(/scope/);
    expect(() => buildCreatorAdd({ ...base, days: 0 })).toThrow(/days/);
    expect(() => buildCreatorAdd({ ...base, days: 1.5 })).toThrow(/days/);
    expect(() => buildCreatorAdd({ ...base, name: "  " })).toThrow(/name/);
  });
});

describe("main", () => {
  afterEach(() => vi.restoreAllMocks());

  test("creator add runs the SQL on the preview database remotely and prints the token once", async () => {
    const run = vi.fn();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main("/repo", ["creator", "add", "--handle", "fuszti", "--name", "Fuszti", "--env", "preview"], run);
    expect(run).toHaveBeenCalledTimes(1);
    const [root, args] = run.mock.calls[0]!;
    expect(root).toBe("/repo");
    expect(args.slice(0, 3)).toEqual(["d1", "execute", "agu-preview"]);
    expect(args).toEqual(expect.arrayContaining(["--remote", "--env", "preview"]));
    const sql = args[args.indexOf("--command") + 1] as string;
    expect(sql).toContain("INSERT INTO creators");
    const out = log.mock.calls.map((c) => c.join(" ")).join("\n");
    const tokens = out.match(/augio_[0-9a-f]{16}_[0-9a-f]{64}/g) ?? [];
    expect(tokens).toHaveLength(1);
    expect(sql).not.toContain(tokens[0]!.split("_")[2]!);
  });

  test("prod uses the agu database, local runs locally, an unknown env or a missing flag fails without running anything", async () => {
    const run = vi.fn();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await main("/r", ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "prod"], run);
    expect(run.mock.calls[0]![1].slice(0, 3)).toEqual(["d1", "execute", "agu"]);
    await main("/r", ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "local"], run);
    expect(run.mock.calls[1]![1]).toContain("--local");
    expect(run.mock.calls[1]![1]).not.toContain("--remote");
    const before = run.mock.calls.length;
    await main("/r", ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "staging"], run);
    await main("/r", ["creator", "add", "--handle", "cubix", "--env", "preview"], run);
    await main("/r", ["creator", "add", "--handle", "api", "--name", "X", "--env", "preview"], run);
    expect(run.mock.calls.length).toBe(before);
    expect(err).toHaveBeenCalledTimes(3);
  });

  test("does not print a token when the database command fails", async () => {
    const run = vi.fn(() => {
      throw new Error("wrangler failed");
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await main("/r", ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "preview"], run);
    expect(log.mock.calls.join(" ")).not.toMatch(/augio_[0-9a-f]{16}_/);
  });

  test("--save writes the token and the API address to a private file and never prints the token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "admin-"));
    const run = vi.fn();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main(
      dir,
      ["creator", "add", "--handle", "fuszti", "--name", "Fuszti", "--env", "preview", "--save", ".env.augio"],
      run,
    );
    const file = readFileSync(join(dir, ".env.augio"), "utf8");
    const token = /^AUGIO_TOKEN=(augio_[0-9a-f]{16}_[0-9a-f]{64})$/m.exec(file)?.[1];
    expect(token).toBeTruthy();
    expect(file).toContain("AUGIO_API=https://pr-1.augiora.com\n");
    expect(statSync(join(dir, ".env.augio")).mode & 0o077).toBe(0);
    const out = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(out).not.toContain(token!);
    expect(out).toContain(".env.augio");
  });

  test("--save refuses to overwrite a file that already holds a token, and runs nothing then", async () => {
    const dir = mkdtempSync(join(tmpdir(), "admin-"));
    writeFileSync(join(dir, ".env.augio"), "AUGIO_TOKEN=augio_keepme\n");
    const run = vi.fn();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await main(
      dir,
      ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "preview", "--save", ".env.augio"],
      run,
    );
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, ".env.augio"), "utf8")).toBe("AUGIO_TOKEN=augio_keepme\n");
    expect(err).toHaveBeenCalled();
  });

  test("--save does not write the file when the database command fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "admin-"));
    const run = vi.fn(() => {
      throw new Error("wrangler failed");
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await main(
      dir,
      ["creator", "add", "--handle", "cubix", "--name", "Cubix", "--env", "preview", "--save", ".env.augio"],
      run,
    );
    expect(() => readFileSync(join(dir, ".env.augio"), "utf8")).toThrow();
  });
});
