import type { Env } from "./env";

type Check = { ok: boolean; status?: number; error?: string };

/** Constant-time string comparison, so the token cannot be guessed byte by byte from response times. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function ping(key: string | undefined, fetchFn: typeof fetch, url: string, headers: (k: string) => Record<string, string>): Promise<Check> {
  if (!key) return { ok: false, error: "no key" };
  try {
    const res = await fetchFn(url, { headers: headers(key), signal: AbortSignal.timeout(8000) });
    await res.body?.cancel();
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

/**
 * `GET /api/health` with `Authorization: Bearer <HEALTH_TOKEN>`: free key-health pings (ledger q30, q43). Each provider's
 * account endpoint answers whether the key works without spending anything. 200 when every check passes, else 503.
 * Without the right token (or with HEALTH_TOKEN unset) it answers 401 and calls nothing.
 */
export async function handleHealth(req: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!env.HEALTH_TOKEN || !given || !sameSecret(given, env.HEALTH_TOKEN)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const [openrouter, gemini, tavily] = await Promise.all([
    ping(env.OPENROUTER_API_KEY, fetchFn, "https://openrouter.ai/api/v1/key", (k) => ({ authorization: `Bearer ${k}` })),
    ping(env.GEMINI_API_KEY, fetchFn, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", (k) => ({ "x-goog-api-key": k })),
    ping(env.TAVILY_API_KEY, fetchFn, "https://api.tavily.com/usage", (k) => ({ authorization: `Bearer ${k}` })),
  ]);
  const checks = { openrouter, gemini, tavily };
  const ok = Object.values(checks).every((c) => c.ok);
  return Response.json({ ok, checks }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
