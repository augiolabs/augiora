import { describe, expect, it, vi } from "vitest";
import { humanCheck, qaPass } from "../../worker/turnstile";
import { handle } from "../../worker/api";
import type { Env } from "../../worker/env";

const QA = "q".repeat(64);
const env = (over: Partial<Env> = {}) =>
  ({ TURNSTILE_SITEKEY: "0xREAL", TURNSTILE_SECRET: "real-secret", QA_TOKEN: QA, ...over }) as unknown as Env;
const req = (headers: Record<string, string> = {}) => new Request("https://pr-1.augiora.com/api/config", { headers });
const siteverify = (success: boolean) => vi.fn(async () => Response.json({ success })) as unknown as typeof fetch;

describe("qaPass", () => {
  it("is true only for the exact QA_TOKEN", () => {
    expect(qaPass(req({ "x-agu-qa": QA }), env())).toBe(true);
    expect(qaPass(req({ "x-agu-qa": QA + "x" }), env())).toBe(false);
    expect(qaPass(req({ "x-agu-qa": "" }), env())).toBe(false);
    expect(qaPass(req(), env())).toBe(false);
  });

  it("is always false where QA_TOKEN is unset or empty (prod, labelled previews)", () => {
    expect(qaPass(req({ "x-agu-qa": QA }), env({ QA_TOKEN: undefined }))).toBe(false);
    expect(qaPass(req({ "x-agu-qa": "" }), env({ QA_TOKEN: "" }))).toBe(false);
  });
});

describe("humanCheck", () => {
  it("skips Turnstile with the QA pass, without calling siteverify", async () => {
    const f = siteverify(false);
    expect(await humanCheck(req({ "x-agu-qa": QA }), env(), f)).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });

  it("falls back to Turnstile for everyone else", async () => {
    expect(await humanCheck(req({ "x-turnstile-token": "t" }), env(), siteverify(true))).toBe(true);
    expect(await humanCheck(req({ "x-turnstile-token": "t", "x-agu-qa": "wrong" }), env(), siteverify(false))).toBe(
      false,
    );
    expect(await humanCheck(req({ "x-agu-qa": QA }), env({ QA_TOKEN: undefined }), siteverify(false))).toBe(false);
  });
});

describe("GET /api/config", () => {
  it("hides the site key from a QA-pass request and never caches that answer", async () => {
    const res = await handle(req({ "x-agu-qa": QA }), env());
    expect(await res.json()).toEqual({ turnstileSiteKey: "" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the real site key to everyone else, varying on the QA header", async () => {
    const res = await handle(req({ "x-agu-qa": "wrong" }), env());
    expect(await res.json()).toEqual({ turnstileSiteKey: "0xREAL" });
    expect(res.headers.get("vary")).toBe("x-agu-qa");
  });
});
