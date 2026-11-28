import { describe, expect, it } from "vitest";
import { askStatus, sendAsk } from "../../src/player/ask";

function fakeFetch(status: number, body = "{}") {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("sendAsk", () => {
  it("posts text as JSON with part, second and token", async () => {
    const { f, calls } = fakeFetch(202, JSON.stringify({ id: "q1" }));
    const r = await sendAsk(f, { kind: "text", text: "why?" }, { part: 2, second: 12.345, token: "tok" });
    expect(r).toEqual({ result: "sent", id: "q1" });
    expect(calls[0]?.url).toBe("/api/ask");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ text: "why?" }));
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h["Content-Type"]).toBe("application/json");
    expect(h["X-Agu-Part"]).toBe("2");
    expect(h["X-Agu-Second"]).toBe("12.3");
    expect(h["X-Turnstile-Token"]).toBe("tok");
  });

  it("posts audio bytes with their own content type", async () => {
    const { f, calls } = fakeFetch(200);
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mp4" });
    await sendAsk(f, { kind: "audio", blob }, { part: 1, second: 0, token: "" });
    expect(calls[0]?.init.body).toBe(blob);
    expect((calls[0]!.init.headers as Record<string, string>)["Content-Type"]).toBe("audio/mp4");
  });

  it("maps 429 to limited, other failures to error", async () => {
    expect(await sendAsk(fakeFetch(429).f, { kind: "text", text: "x" }, { part: 1, second: 0, token: "" })).toEqual({
      result: "limited",
    });
    expect(await sendAsk(fakeFetch(500).f, { kind: "text", text: "x" }, { part: 1, second: 0, token: "" })).toEqual({
      result: "error",
    });
    const boom = (async () => {
      throw new Error("net");
    }) as unknown as typeof fetch;
    expect(await sendAsk(boom, { kind: "text", text: "x" }, { part: 1, second: 0, token: "" })).toEqual({
      result: "error",
    });
  });

  it("reads the question status with a refusal message, and null on anything unexpected", async () => {
    const refused = fakeFetch(200, JSON.stringify({ id: "q1", status: "refused", message: "Not here." }));
    expect(await askStatus(refused.f, "q1")).toEqual({ status: "refused", message: "Not here." });
    expect(refused.calls[0]?.url).toBe("/api/ask/q1");
    expect(await askStatus(fakeFetch(200, JSON.stringify({ status: "done", part: 4 })).f, "q1")).toEqual({
      status: "done",
    });
    expect(await askStatus(fakeFetch(200, JSON.stringify({ status: "weird" })).f, "q1")).toBeNull();
    expect(await askStatus(fakeFetch(404).f, "q1")).toBeNull();
  });
});

describe("an augio ask", () => {
  const base = "/api/a/fuszti/claude-code-setup";

  it("posts to <base>/ask with the session header, keeping the question context", async () => {
    const { f, calls } = fakeFetch(202, JSON.stringify({ id: "q7" }));
    const r = await sendAsk(
      f,
      { kind: "text", text: "hi" },
      { part: 3, second: 4.51, token: "tok", base, session: "s1.sid.1.sig" },
    );
    expect(r).toEqual({ result: "sent", id: "q7" });
    expect(calls[0]?.url).toBe(`${base}/ask`);
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h["X-Agu-Part"]).toBe("3");
    expect(h["X-Agu-Second"]).toBe("4.5");
    expect(h["X-Turnstile-Token"]).toBe("tok");
    expect(h["X-Agu-Session"]).toBe("s1.sid.1.sig");
  });

  it("sends no session header when there is none", async () => {
    const { f, calls } = fakeFetch(202, "{}");
    await sendAsk(f, { kind: "text", text: "x" }, { part: 1, second: 0, token: "t", base });
    expect((calls[0]!.init.headers as Record<string, string>)["X-Agu-Session"]).toBeUndefined();
  });

  it("maps a missing or invalid session's 401 to error", async () => {
    const ctx = { part: 1, second: 0, token: "t", base, session: "s1.sid.1.sig" };
    expect(await sendAsk(fakeFetch(401).f, { kind: "text", text: "x" }, ctx)).toEqual({ result: "error" });
  });

  it("reads the status at <base>/ask/<id> with the session header", async () => {
    const { f, calls } = fakeFetch(200, JSON.stringify({ status: "done" }));
    expect(await askStatus(f, "q7", { base, session: "s1.sid.1.sig" })).toEqual({ status: "done" });
    expect(calls[0]?.url).toBe(`${base}/ask/q7`);
    expect((calls[0]!.init.headers as Record<string, string>)["X-Agu-Session"]).toBe("s1.sid.1.sig");
  });

  it("without a base stays on /api/ask and /api/ask/<id> exactly as before", async () => {
    const { f, calls } = fakeFetch(202, "{}");
    await sendAsk(f, { kind: "text", text: "x" }, { part: 1, second: 0, token: "t" });
    expect(calls[0]?.url).toBe("/api/ask");
    expect((calls[0]!.init.headers as Record<string, string>)["X-Agu-Session"]).toBeUndefined();
    const status = fakeFetch(200, JSON.stringify({ status: "pending" }));
    expect(await askStatus(status.f, "q1", {})).toEqual({ status: "pending" });
    expect(status.calls[0]?.url).toBe("/api/ask/q1");
  });
});
