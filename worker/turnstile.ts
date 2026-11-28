import { useFakes, type Env } from "./env";

/** Cloudflare's documented test secret: always passes. Used locally only. */
export const TEST_SECRET_PASS = "1x0000000000000000000000000000000AA";
export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** True when Cloudflare confirms the token. The fetch is injectable so tests never reach the network. */
export async function verifyTurnstile(token: string, ip: string, env: Env, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!token || token.length > 2048) return false;
  const secret = env.TURNSTILE_SECRET ?? (useFakes(env) ? TEST_SECRET_PASS : undefined);
  if (!secret) return false;
  try {
    const res = await fetchFn(SITEVERIFY, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }).toString(),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { success?: unknown };
    return body.success === true;
  } catch {
    return false;
  }
}
