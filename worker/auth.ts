/**
 * Creator authentication: scoped API tokens. `authenticate` is the single seam every creator route goes through; a login
 * system (a human session, or Clerk and Better Auth) would add one more way to return a `Principal` and nothing else changes.
 *
 * A token is `augio_<id>_<secret>`: the id (16 hex) finds the row, the secret (64 hex) is shown once and only its SHA-256
 * is stored. Every failure looks the same to the caller (null), so a token cannot be probed for which part was wrong.
 */
import { SCOPES, TOKEN_RE, hashSecret, newToken, sameHash, type Scope } from "./token";

export { SCOPES, hashSecret, newToken, type Scope };

/** `expiresAt` (ISO) is the token's own end, so a token it creates can be capped to it. */
export type Principal = {
  creatorId: string;
  handle: string;
  scopes: Scope[];
  tokenId: string;
  via: "token";
  expiresAt: string | null;
};

/** `last_used_at` is rewritten at most this often, so a busy token does not write on every request. */
const LAST_USED_EVERY_MS = 60_000;

type Row = {
  id: string;
  creator_id: string;
  secret_hash: string;
  scopes: string;
  expires_at: string | null;
  paused: number;
  last_used_at: string | null;
  handle: string;
  status: string;
};

export async function authenticate(req: Request, db: D1Database, now: Date): Promise<Principal | null> {
  const m = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "");
  const t = m ? TOKEN_RE.exec(m[1]!) : null;
  if (!t) return null;
  const [, id, secret] = t;
  // Hash before the lookup, so an unknown id costs the same as a wrong secret.
  const hash = await hashSecret(secret!);
  const row = await db
    .prepare(
      "SELECT t.id, t.creator_id, t.secret_hash, t.scopes, t.expires_at, t.paused, t.last_used_at, c.handle, c.status FROM api_tokens t JOIN creators c ON c.id = t.creator_id WHERE t.id = ?",
    )
    .bind(id)
    .first<Row>();
  if (!row || !sameHash(row.secret_hash, hash)) return null;
  const at = now.toISOString();
  if (row.paused !== 0 || row.status !== "active" || (row.expires_at !== null && row.expires_at <= at)) return null;
  let scopes: Scope[];
  try {
    const parsed: unknown = JSON.parse(row.scopes);
    if (!Array.isArray(parsed)) return null;
    scopes = parsed.filter((s): s is Scope => SCOPES.includes(s as Scope));
  } catch {
    return null;
  }
  if (row.last_used_at === null || Date.parse(row.last_used_at) <= now.getTime() - LAST_USED_EVERY_MS) {
    await db
      .prepare("UPDATE api_tokens SET last_used_at = ?1 WHERE id = ?2 AND (last_used_at IS ?3)")
      .bind(at, row.id, row.last_used_at)
      .run();
  }
  return {
    creatorId: row.creator_id,
    handle: row.handle,
    scopes,
    tokenId: row.id,
    via: "token",
    expiresAt: row.expires_at,
  };
}

export const authorize = (p: Principal, scope: Scope): boolean => p.scopes.includes(scope);

/** Inserts a token for a creator; the returned `token` is the only time the secret exists outside the caller's hands. */
export async function createToken(
  db: D1Database,
  o: { creatorId: string; description: string; scopes: Scope[]; expiresAt: Date | null; createdBy?: string },
): Promise<{ id: string; token: string }> {
  const bad = o.scopes.find((s) => !SCOPES.includes(s));
  if (bad !== undefined) throw new Error(`unknown scope: ${String(bad)}`);
  const t = newToken();
  await db
    .prepare(
      "INSERT INTO api_tokens (id, creator_id, description, secret_hash, scopes, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      t.id,
      o.creatorId,
      o.description,
      await hashSecret(t.secret),
      JSON.stringify([...new Set(o.scopes)]),
      o.expiresAt?.toISOString() ?? null,
      o.createdBy ?? null,
    )
    .run();
  return { id: t.id, token: t.token };
}

/** What a creator sees of a token: never the secret or its hash. */
export type TokenInfo = {
  id: string;
  description: string;
  scopes: Scope[];
  expires_at: string | null;
  paused: boolean;
  last_used_at: string | null;
  created_at: string;
};

/** A creator may hold at most this many tokens, so a leaked token cannot fill the table. */
export const MAX_TOKENS = 50;

const parseScopes = (text: string): Scope[] => {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((s): s is Scope => SCOPES.includes(s as Scope)) : [];
  } catch {
    return [];
  }
};

export async function listTokens(db: D1Database, creatorId: string): Promise<TokenInfo[]> {
  const { results } = await db
    .prepare(
      "SELECT id, description, scopes, expires_at, paused, last_used_at, created_at FROM api_tokens WHERE creator_id = ? ORDER BY created_at, id",
    )
    .bind(creatorId)
    .all<{
      id: string;
      description: string;
      scopes: string;
      expires_at: string | null;
      paused: number;
      last_used_at: string | null;
      created_at: string;
    }>();
  return results.map((r) => ({
    id: r.id,
    description: r.description,
    scopes: parseScopes(r.scopes),
    expires_at: r.expires_at,
    paused: r.paused === 1,
    last_used_at: r.last_used_at,
    created_at: r.created_at,
  }));
}

export async function countTokens(db: D1Database, creatorId: string): Promise<number> {
  return (
    (
      await db
        .prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE creator_id = ?")
        .bind(creatorId)
        .first<{ n: number }>()
    )?.n ?? 0
  );
}

/** A new secret under the same id; the old secret stops working at once. Null when the creator has no such token. */
export async function rollToken(
  db: D1Database,
  creatorId: string,
  id: string,
): Promise<{ id: string; token: string } | null> {
  const fresh = newToken();
  const r = await db
    .prepare("UPDATE api_tokens SET secret_hash = ?1, last_used_at = NULL WHERE id = ?2 AND creator_id = ?3")
    .bind(await hashSecret(fresh.secret), id, creatorId)
    .run();
  return (r.meta.changes ?? 0) === 0 ? null : { id, token: `augio_${id}_${fresh.secret}` };
}

export async function setPaused(db: D1Database, creatorId: string, id: string, paused: boolean): Promise<boolean> {
  const r = await db
    .prepare("UPDATE api_tokens SET paused = ?1 WHERE id = ?2 AND creator_id = ?3")
    .bind(paused ? 1 : 0, id, creatorId)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function deleteToken(db: D1Database, creatorId: string, id: string): Promise<boolean> {
  const r = await db.prepare("DELETE FROM api_tokens WHERE id = ?1 AND creator_id = ?2").bind(id, creatorId).run();
  return (r.meta.changes ?? 0) > 0;
}

/** The scopes of one of this creator's tokens, or null when it is not theirs. */
export async function tokenScopes(db: D1Database, creatorId: string, id: string): Promise<Scope[] | null> {
  const r = await db
    .prepare("SELECT scopes FROM api_tokens WHERE id = ? AND creator_id = ?")
    .bind(id, creatorId)
    .first<{ scopes: string }>();
  return r ? parseScopes(r.scopes) : null;
}
