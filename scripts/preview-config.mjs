// `node scripts/preview-config.mjs --pr <N> --bundle <dir> --assets <dir> [--fake] [--vars-from <PR's wrangler.jsonc>] [--db <name>:<id>] [--bucket <name>] [--migrations <dir>] --out <file>`
//
// Writes the wrangler config that deploys one PR preview (ledger q4, q5, q42, q44). It runs in the deploy job, which
// holds the Cloudflare token, so it comes from main and reads main's wrangler.jsonc: the PR decides the code that runs
// on Cloudflare (the prebuilt bundle and assets), never the bindings, routes or names. A PR that edited wrangler.jsonc
// to bind prod's D1 would still get env.preview's bindings here. Only a trusted preview may bring its own plain vars
// (--vars-from, the PR's env.preview.vars), so the preview shows what the PR will do once merged.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/** JSON with // and /* comments and trailing commas, as wrangler.jsonc allows; strings are kept intact. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * The preview config: env.preview of `base` with the PR's names, its custom domain pr-<N>.augiora.com, the prebuilt
 * bundle (no_bundle, the wasm and markdown modules found next to index.js) and, when given, its own D1 and bucket.
 * `fake` (a labelled PR of someone else, run without keys): USE_FAKES, no Workers AI binding and no "/" redirect, so the
 * preview serves the bundled stand-in with the fake model and voice and costs nothing.
 * `vars` (a trusted PR's own env.preview.vars) replaces main's vars; fake mode ignores it.
 */
export function previewConfig(base, o) {
  if (!Number.isInteger(o.pr) || o.pr < 1) throw new Error("--pr must be a positive whole number");
  const env = base.env?.preview;
  if (!env) throw new Error("wrangler.jsonc has no env.preview");
  const d1 = env.d1_databases[0];
  const r2 = env.r2_buckets[0];
  return {
    name: `agu-pr-${o.pr}`,
    main: resolve(o.bundle, "index.js"),
    compatibility_date: base.compatibility_date,
    ...(base.compatibility_flags ? { compatibility_flags: base.compatibility_flags } : {}),
    no_bundle: true,
    find_additional_modules: true,
    base_dir: resolve(o.bundle),
    rules: [
      { type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: true },
      { type: "Text", globs: ["**/*.md"], fallthrough: true },
    ],
    observability: env.observability,
    workers_dev: false,
    routes: [{ pattern: `pr-${o.pr}.augiora.com`, custom_domain: true }],
    assets: { ...env.assets, directory: resolve(o.assets) },
    d1_databases: [
      {
        ...d1,
        ...(o.db ? { database_name: o.db.name, database_id: o.db.id } : {}),
        migrations_dir: o.migrations ? resolve(o.migrations) : d1.migrations_dir,
      },
    ],
    r2_buckets: [{ ...r2, ...(o.bucket ? { bucket_name: o.bucket } : {}) }],
    ...(o.fake ? {} : { ai: env.ai }),
    workflows: env.workflows.map((w) => ({ ...w, name: `agu-ask-pr-${o.pr}` })),
    vars: o.fake ? fakeVars(env.vars) : o.vars ? plainVars(o.vars) : env.vars,
  };
}

function plainVars(vars) {
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) throw new Error("the PR's vars must be an object");
  for (const [k, v] of Object.entries(vars))
    if (typeof v !== "string") throw new Error(`the PR's var ${k} must be a string`);
  return vars;
}

function fakeVars(vars) {
  const { ROOT_REDIRECT: _, ...rest } = vars;
  return { ...rest, USE_FAKES: "true" };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const db = arg("--db");
  const varsFrom = arg("--vars-from");
  const [dbName, dbId] = db ? db.split(":") : [];
  const config = previewConfig(parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")), {
    pr: Number(arg("--pr")),
    bundle: arg("--bundle"),
    assets: arg("--assets"),
    db: db ? { name: dbName, id: dbId } : undefined,
    bucket: arg("--bucket"),
    migrations: arg("--migrations"),
    fake: argv.includes("--fake"),
    vars: varsFrom ? parseJsonc(readFileSync(varsFrom, "utf8")).env?.preview?.vars : undefined,
  });
  writeFileSync(arg("--out"), JSON.stringify(config, null, 2));
  console.log(
    `wrote the config of ${config.name} on ${config.routes[0].pattern} (${config.vars.USE_FAKES ? "fake mode, " : ""}${varsFrom ? "the PR's vars, " : ""}D1 ${config.d1_databases[0].database_name}, R2 ${config.r2_buckets[0].bucket_name})`,
  );
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], "file://").href) main(process.argv.slice(2));
