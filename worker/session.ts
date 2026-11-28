import { useFakes, type Env } from "./env";
import { randomHex } from "./token";

/**
 * Reading sessions: an anonymous, signed token per browser and augio. The id is random and the HMAC covers the augio id,
 * so nobody can mint ids to dodge per-session limits or reuse a token on another augio. Format `s1.<sid>.<exp>.<sig>`.
 */
export const SESSION_TTL_SEC = 30 * 86_400;
const LOCAL_SECRET = "augio-local-only-session-secret";
const SID_RE = /^[0-9a-f]{32}$/;

const enc = new TextEncoder();

function secretOf(env: Env): string {
  const s = env.SESSION_SECRET ?? (useFakes(env) ? LOCAL_SECRET : undefined);
  if (!s) throw new Error("SESSION_SECRET is not set");
  return s;
}

const key = (env: Env, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", enc.encode(secretOf(env)), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
const payload = (augioId: string, sid: string, exp: string) => enc.encode(`${augioId}|${sid}|${exp}`);

const toB64Url = (b: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
function fromB64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function issueSession(env: Env, augioId: string, now: Date): Promise<string> {
  const sid = randomHex(16);
  const exp = String(Math.floor(now.getTime() / 1000) + SESSION_TTL_SEC);
  const sig = toB64Url(await crypto.subtle.sign("HMAC", await key(env, "sign"), payload(augioId, sid, exp)));
  return `s1.${sid}.${exp}.${sig}`;
}

/** The session id when the token is genuine, unexpired and for this augio; otherwise null. */
export async function verifySession(
  env: Env,
  augioId: string,
  token: string,
  now: Date,
): Promise<{ sid: string } | null> {
  const p = token.split(".");
  if (p.length !== 4 || p[0] !== "s1") return null;
  const [, sid, exp, sig] = p as [string, string, string, string];
  if (!SID_RE.test(sid) || !/^\d{1,12}$/.test(exp) || Number(exp) <= Math.floor(now.getTime() / 1000)) return null;
  const raw = fromB64Url(sig);
  if (!raw) return null;
  const ok = await crypto.subtle.verify("HMAC", await key(env, "verify"), raw, payload(augioId, sid, exp));
  return ok ? { sid } : null;
}

/** A short stable label for a reader, per augio: the creator can tell readers apart without ever seeing a session id. */
export async function sessionLabel(env: Env, augioId: string, sid: string): Promise<string> {
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", await key(env, "sign"), enc.encode(`label|${augioId}|${sid}`)),
  );
  return Array.from(sig.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}
