import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script without types
import { parseJsonc, previewConfig } from "../../scripts/preview-config.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const base = parseJsonc(readFileSync(join(ROOT, "wrangler.jsonc"), "utf8"));

describe("parseJsonc", () => {
  it("drops comments and trailing commas but keeps // and /* inside strings", () => {
    expect(parseJsonc('{ // c\n "a": "https://x//y", /* b */ "b": ["/*", "*/",], }')).toEqual({
      a: "https://x//y",
      b: ["/*", "*/"],
    });
  });
  it("reads the repo's wrangler.jsonc", () => {
    expect(Object.keys(base.env)).toEqual(["preview", "prod"]);
  });
});

describe("previewConfig", () => {
  const cfg = previewConfig(base, {
    pr: 42,
    bundle: "/tmp/pr/out",
    assets: "/tmp/pr/dist",
    migrations: "/tmp/pr/migrations",
  });

  it("names the Worker, the Workflow and the custom domain after the PR", () => {
    expect(cfg.name).toBe("agu-pr-42");
    expect(cfg.workflows).toEqual([{ ...base.env.preview.workflows[0], name: "agu-ask-pr-42" }]);
    expect(cfg.routes).toEqual([{ pattern: "pr-42.augiora.com", custom_domain: true }]);
    expect(cfg.workers_dev).toBe(false);
  });

  it("deploys the prebuilt bundle as is, with its wasm and markdown modules", () => {
    expect(cfg.main).toBe("/tmp/pr/out/index.js");
    expect(cfg.no_bundle).toBe(true);
    expect(cfg.find_additional_modules).toBe(true);
    expect(cfg.rules.map((r: { type: string }) => r.type)).toEqual(["CompiledWasm", "Text"]);
    expect(cfg.assets.directory).toBe("/tmp/pr/dist");
  });

  it("binds only env.preview's data stores and vars, never prod's", () => {
    expect(cfg.d1_databases[0].database_id).toBe(base.env.preview.d1_databases[0].database_id);
    expect(cfg.d1_databases[0].database_id).not.toBe(base.env.prod.d1_databases[0].database_id);
    expect(cfg.r2_buckets[0].bucket_name).toBe("agu-audio-preview");
    expect(cfg.vars).toEqual(base.env.preview.vars);
    expect(cfg.d1_databases[0].database_name).toBe("agu-preview");
    expect(cfg.vars.TURNSTILE_SITEKEY).toBe(base.env.preview.vars.TURNSTILE_SITEKEY);
  });

  it("gives a migration PR its own D1 and bucket, and its migrations folder", () => {
    const own = previewConfig(base, {
      pr: 7,
      bundle: "b",
      assets: "a",
      db: { name: "agu-pr-7", id: "abc" },
      bucket: "agu-audio-pr-7",
      migrations: "/m",
    });
    expect(own.d1_databases[0]).toMatchObject({
      binding: "DB",
      database_name: "agu-pr-7",
      database_id: "abc",
      migrations_dir: "/m",
    });
    expect(own.r2_buckets[0]).toEqual({ binding: "AUDIO", bucket_name: "agu-audio-pr-7" });
  });

  it("fake mode: no keys needed, no Workers AI, no redirect to an augio its empty D1 lacks", () => {
    const fake = previewConfig(base, {
      pr: 9,
      bundle: "b",
      assets: "a",
      fake: true,
      db: { name: "agu-pr-9", id: "x" },
      bucket: "agu-audio-pr-9",
    });
    expect(fake.vars.USE_FAKES).toBe("true");
    expect(fake.vars.ROOT_REDIRECT).toBeUndefined();
    expect(fake.ai).toBeUndefined();
    expect(fake.d1_databases[0].database_name).toBe("agu-pr-9");
    expect(cfg.ai).toEqual(base.env.preview.ai);
    expect(cfg.vars.USE_FAKES).toBeUndefined();
  });

  it("refuses a PR number that is not a positive whole number", () => {
    for (const pr of [0, -1, 1.5, Number.NaN])
      expect(() => previewConfig(base, { pr, bundle: "b", assets: "a" })).toThrow(/--pr/);
  });
});

describe("previewConfig with the PR's own vars (trusted previews)", () => {
  const o = { pr: 7, bundle: "/b", assets: "/a" };
  const prVars = { GLOBAL_DAILY_LIMIT: "9", NEW_FLAG: "on" };

  it("uses the PR's env.preview vars instead of main's, so a var the PR drops is gone", () => {
    const cfg = previewConfig(base, { ...o, vars: prVars });
    expect(cfg.vars).toEqual(prVars);
    expect(cfg.vars.ROOT_REDIRECT).toBeUndefined();
  });

  it("still takes the bindings, names and domain from main", () => {
    const cfg = previewConfig(base, { ...o, vars: prVars });
    expect(cfg.d1_databases[0].database_id).toBe(base.env.preview.d1_databases[0].database_id);
    expect(cfg.routes[0].pattern).toBe("pr-7.augiora.com");
  });

  it("refuses vars that are not plain strings", () => {
    expect(() => previewConfig(base, { ...o, vars: { A: 1 } })).toThrow(/string/);
    expect(() => previewConfig(base, { ...o, vars: ["x"] })).toThrow(/object/);
  });

  it("fake mode ignores the PR's vars", () => {
    expect(previewConfig(base, { ...o, fake: true, vars: prVars }).vars.NEW_FLAG).toBeUndefined();
  });
});
