import { useFakes, type Env } from "./env";
import { sameSecret } from "./secret";

/** Cloudflare's documented test secret: always passes. Used locally only. */
export const TEST_SECRET_PASS = "1x0000000000000000000000000000000AA";
export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** True when Cloudflare confirms the token. The fetch is injectable so tests never reach the network. */
export async function verifyTurnstile(
  token: string,
  ip: string,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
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

/**
 * The QA pass for trusted PR previews: a request whose `x-agu-qa` header matches the QA_TOKEN secret is treated as a
 * human, so a coding agent can test a preview (Playwright with extraHTTPHeaders) without solving Turnstile. Only trusted
 * previews get QA_TOKEN; prod and labelled previews of other people's PRs never do, so there it is always false.
 */
export function qaPass(req: Request, env: Env): boolean {
  const given = req.headers.get("x-agu-qa") ?? "";
  return !!env.QA_TOKEN && given.length > 0 && sameSecret(given, env.QA_TOKEN);
}

/** The human check before anything is spent: the QA pass, else the request's Turnstile token. */
export async function humanCheck(req: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (qaPass(req, env)) return true;
  return verifyTurnstile(
    req.headers.get("x-turnstile-token") ?? "",
    req.headers.get("cf-connecting-ip") ?? "local",
    env,
    fetchFn,
  );
}
