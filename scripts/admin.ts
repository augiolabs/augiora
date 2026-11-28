import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { validHandle } from "../worker/augio";
import { SCOPES, newToken, type Scope } from "../worker/token";

/**
 * The platform owner's command: `npm run admin -- creator add --handle fuszti --name "Fuszti" [--scopes read,publish] [--days 365] [--save .env.augio] --env preview|prod|local`.
 * It creates a creator and the first token straight in D1 through wrangler and shows the token once (or, with --save, writes it to a private file and never shows it). The SQL carries only
 * the SHA-256 of the secret. Creators are added by hand for now; a signup flow would replace this command, not the tables.
 */
const USAGE =
  'usage: npm run admin -- creator add --handle <handle> --name "<Name>" [--scopes read,publish,voice,tokens] [--days 365] [--save .env.augio] --env preview|prod|local';
const DATABASES = {
  // Every PR preview shares this D1 (unless the PR adds a migration), so a creator added here works on each pr-<N>.augiora.com.
  preview: { name: "agu-preview", args: ["--remote", "--env", "preview"], api: "https://pr-1.augiora.com" },
  prod: { name: "agu", args: ["--remote", "--env", "prod"], api: "https://augiora.com" },
  local: { name: "agu", args: ["--local"], api: "http://127.0.0.1:8789" },
} as const;

const q = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const hex = (n: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

export function buildCreatorAdd(o: { handle: string; name: string; scopes: Scope[]; days: number; now: Date }): {
  sql: string;
  token: string;
} {
  if (!validHandle(o.handle))
    throw new Error(`handle "${o.handle}" is not allowed: use 2-40 characters from a-z, 0-9 and "-", not reserved`);
  const name = o.name.trim();
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name))
    throw new Error("name must be 1-80 printable characters");
  if (o.scopes.length === 0) throw new Error(`at least one scope is needed (${SCOPES.join(", ")})`);
  const badScope = o.scopes.find((s) => !SCOPES.includes(s));
  if (badScope !== undefined) throw new Error(`unknown scope "${String(badScope)}" (${SCOPES.join(", ")})`);
  if (!Number.isInteger(o.days) || o.days < 1 || o.days > 3650)
    throw new Error("days must be a whole number from 1 to 3650");
  const t = newToken();
  const creatorId = hex(8);
  const expires = new Date(o.now.getTime() + o.days * 86_400_000).toISOString();
  const hash = createHash("sha256").update(t.secret).digest("hex");
  const sql =
    `INSERT INTO creators (id, handle, name) VALUES (${q(creatorId)}, ${q(o.handle)}, ${q(name)}); ` +
    `INSERT INTO api_tokens (id, creator_id, description, secret_hash, scopes, expires_at, created_by) VALUES (${q(t.id)}, ${q(creatorId)}, 'first token', ${q(hash)}, ${q(JSON.stringify([...new Set(o.scopes)]))}, ${q(expires)}, 'admin');`;
  return { sql, token: t.token };
}

const arg = (argv: string[], flag: string): string | undefined => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** Runs `wrangler <args>` from the repository root. Injected in tests. */
export type Run = (root: string, args: string[]) => void;
const runWrangler: Run = (root, args) => {
  execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", ...args], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
  });
};

export async function main(root: string, argv = process.argv.slice(2), run: Run = runWrangler): Promise<void> {
  try {
    if (argv[0] !== "creator" || argv[1] !== "add") throw new Error(USAGE);
    const handle = arg(argv, "--handle");
    const name = arg(argv, "--name");
    const env = arg(argv, "--env");
    if (!handle || !name || !env || !(env in DATABASES)) throw new Error(USAGE);
    const scopes = (arg(argv, "--scopes") ?? SCOPES.join(",")).split(",").map((s) => s.trim()) as Scope[];
    const { sql, token } = buildCreatorAdd({
      handle,
      name,
      scopes,
      days: Number(arg(argv, "--days") ?? 365),
      now: new Date(),
    });
    const db = DATABASES[env as keyof typeof DATABASES];
    const save = arg(argv, "--save");
    const saveTo = save ? resolve(root, save) : undefined;
    // Checked before anything is created: a saved token must never overwrite another one.
    if (saveTo && existsSync(saveTo) && /^AUGIO_TOKEN=/m.test(readFileSync(saveTo, "utf8")))
      throw new Error(`${save} already holds an AUGIO_TOKEN; move it aside first`);
    run(root, ["d1", "execute", db.name, ...db.args, "--command", sql]);
    if (saveTo) {
      appendFileSync(saveTo, `AUGIO_TOKEN=${token}\nAUGIO_API=${db.api}\n`, { mode: 0o600 });
      chmodSync(saveTo, 0o600);
      console.log(
        `Creator "${handle}" created on ${env}. The token is saved in ${save} (private, git-ignored) and is not shown.`,
      );
    } else {
      console.log(
        `Creator "${handle}" created on ${env}. This token is shown once; store it as AUGIO_TOKEN in .env.augio:\n\n${token}\n`,
      );
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
  }
}
