import { useFakes, type Env } from "./env";

/** Sized for the ElevenLabs Creator plan: a follow-up voices up to 1200 characters, so 3 a day stays well inside the monthly quota. */
export const DEFAULT_GLOBAL_LIMIT = 3;
export const DEFAULT_VISITOR_LIMIT = 2;
export const MAX_TEXT = 2000;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const LOCAL_SECRET = "agu-local-only-rate-secret";

export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export function limitsFrom(env: Env): { global: number; visitor: number } {
  const num = (v: string | undefined, d: number) =>
    v !== undefined && Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : d;
  return {
    global: num(env.GLOBAL_DAILY_LIMIT, DEFAULT_GLOBAL_LIMIT),
    visitor: num(env.VISITOR_DAILY_LIMIT, DEFAULT_VISITOR_LIMIT),
  };
}

/** HMAC-SHA256 of IP and UTC date: the same visitor maps to a new key each day, and the raw IP is never stored. */
export async function visitorKey(env: Env, ip: string, day: string): Promise<string> {
  const secret = env.RATE_SECRET ?? (useFakes(env) ? LOCAL_SECRET : undefined);
  if (!secret) throw new Error("RATE_SECRET is not set");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${ip}|${day}`)));
  return "v:" + [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Reservation = { ok: true } | { ok: false; reason: "visitor" | "global" };

async function take(db: D1Database, day: string, scope: string, limit: number): Promise<boolean> {
  await db.prepare("INSERT OR IGNORE INTO daily_counts (day, scope, count) VALUES (?, ?, 0)").bind(day, scope).run();
  // One atomic statement: the count only moves while it is below the limit, so concurrent requests cannot pass the cap.
  const r = await db
    .prepare("UPDATE daily_counts SET count = count + 1 WHERE day = ? AND scope = ? AND count < ?")
    .bind(day, scope, limit)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

/** Spends one visitor count and one global count, or neither. Call only after Turnstile succeeded. */
export async function reserve(
  db: D1Database,
  day: string,
  visitor: string,
  lim: { global: number; visitor: number },
): Promise<Reservation> {
  await db.prepare("DELETE FROM daily_counts WHERE day < ?").bind(day).run();
  if (!(await take(db, day, visitor, lim.visitor))) return { ok: false, reason: "visitor" };
  if (!(await take(db, day, "global", lim.global))) {
    await giveBack(db, day, visitor);
    return { ok: false, reason: "global" };
  }
  return { ok: true };
}

async function giveBack(db: D1Database, day: string, scope: string): Promise<void> {
  await db
    .prepare("UPDATE daily_counts SET count = MAX(count - 1, 0) WHERE day = ? AND scope = ?")
    .bind(day, scope)
    .run();
}

/** The per-session, per-augio and per-creator daily caps for augio follow-ups (all scopes live in `daily_counts`). */
export function augioLimitsFrom(env: Env): { session: number; augio: number; creator: number } {
  const num = (v: string | undefined, d: number) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : d);
  return {
    session: num(env.SESSION_DAILY_LIMIT, 10),
    augio: num(env.AUGIO_DAILY_LIMIT, 30),
    creator: num(env.CREATOR_DAILY_LIMIT, 100),
  };
}

/** Spends one count in every scope, or none: the first scope at its limit is named and the counts already taken go back. */
export async function reserveMany(
  db: D1Database,
  day: string,
  scopes: { scope: string; limit: number }[],
): Promise<{ ok: true } | { ok: false; scope: string }> {
  await db.prepare("DELETE FROM daily_counts WHERE day < ?").bind(day).run();
  const taken: string[] = [];
  for (const s of scopes) {
    if (!(await take(db, day, s.scope, s.limit))) {
      for (const t of taken) await giveBack(db, day, t);
      return { ok: false, scope: s.scope };
    }
    taken.push(s.scope);
  }
  return { ok: true };
}

export async function releaseMany(db: D1Database, day: string, scopes: string[]): Promise<void> {
  for (const s of scopes) await giveBack(db, day, s);
}

/** Returns a reservation when the question could not be queued after all. */
export async function release(db: D1Database, day: string, visitor: string): Promise<void> {
  await giveBack(db, day, visitor);
  await giveBack(db, day, "global");
}
