import { describe, expect, it, vi } from "vitest";
import { handleHealth } from "../../worker/health";
import type { Env } from "../../worker/env";

const KEYS = {
  HEALTH_TOKEN: "h".repeat(40),
  OPENROUTER_API_KEY: "or-key",
  GEMINI_API_KEY: "gm-key",
  TAVILY_API_KEY: "tv-key",
};
const env = (over: Partial<Env> = {}) => ({ ...KEYS, ...over }) as unknown as Env;
const req = (token?: string) =>
  new Request("https://x.test/api/health", { headers: token ? { authorization: `Bearer ${token}` } : {} });

/** A fetch stub that answers each provider with the given status and records what it was asked. */
function providers(status: Partial<Record<"openrouter" | "gemini" | "tavily", number>> = {}) {
  const calls: Request[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = new Request(input, init);
    calls.push(r);
    const host = new URL(r.url).host;
    const name = host.includes("openrouter") ? "openrouter" : host.includes("googleapis") ? "gemini" : "tavily";
    return new Response("{}", { status: status[name] ?? 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("GET /api/health", () => {
  it("answers 401 without the token, with a wrong token, and when HEALTH_TOKEN is not set, and calls no provider", async () => {
    const p = providers();
    expect((await handleHealth(req(), env(), p.fn)).status).toBe(401);
    expect((await handleHealth(req("wrong"), env(), p.fn)).status).toBe(401);
    expect((await handleHealth(req(""), env({ HEALTH_TOKEN: "" }), p.fn)).status).toBe(401);
    expect((await handleHealth(req("x"), env({ HEALTH_TOKEN: undefined }), p.fn)).status).toBe(401);
    expect(p.calls).toHaveLength(0);
  });

  it("pings each provider's free endpoint with its key and answers 200 when all are healthy", async () => {
    const p = providers();
    const res = await handleHealth(req(KEYS.HEALTH_TOKEN), env(), p.fn);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      checks: {
        openrouter: { ok: true, status: 200 },
        gemini: { ok: true, status: 200 },
        tavily: { ok: true, status: 200 },
      },
    });
    const byHost = Object.fromEntries(p.calls.map((c) => [new URL(c.url).host, c]));
    expect(byHost["openrouter.ai"]!.url).toBe("https://openrouter.ai/api/v1/key");
    expect(byHost["openrouter.ai"]!.headers.get("authorization")).toBe("Bearer or-key");
    expect(byHost["generativelanguage.googleapis.com"]!.headers.get("x-goog-api-key")).toBe("gm-key");
    expect(byHost["generativelanguage.googleapis.com"]!.url).not.toContain("gm-key");
    expect(byHost["api.tavily.com"]!.url).toBe("https://api.tavily.com/usage");
    expect(byHost["api.tavily.com"]!.headers.get("authorization")).toBe("Bearer tv-key");
  });

  it("answers 503 and names the failing provider when a key is revoked or missing, without echoing any key", async () => {
    const p = providers({ openrouter: 401 });
    const res = await handleHealth(req(KEYS.HEALTH_TOKEN), env({ TAVILY_API_KEY: undefined }), p.fn);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      ok: false,
      checks: {
        openrouter: { ok: false, status: 401 },
        gemini: { ok: true, status: 200 },
        tavily: { ok: false, error: "no key" },
      },
    });
    expect(JSON.stringify(body)).not.toMatch(/or-key|gm-key|tv-key/);
  });

  it("reports a network error as a failed check", async () => {
    const fn = vi.fn(async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    const res = await handleHealth(req(KEYS.HEALTH_TOKEN), env(), fn);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { checks: Record<string, unknown> }).checks.gemini).toEqual({
      ok: false,
      error: "unreachable",
    });
  });
});

describe("routing", () => {
  it("routes GET /api/health on a multi-augio deployment (no fakes, no AGU_SLUG)", async () => {
    const { routeRequest } = await import("../../worker/router");
    const res = await routeRequest(new Request("https://x.test/api/health"), env());
    expect(res.status).toBe(401);
  });
});
