import { describe, expect, it } from "vitest";
import { TAVILY_URL, TavilySearch } from "../../src/agent/tavily";

function fake(body: unknown, status = 200) {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe("TavilySearch", () => {
  it("posts a basic search for at most 5 results with a bearer key", async () => {
    const { f, seen } = fake({ results: [] });
    await new TavilySearch({ apiKey: "tvly-test", fetch: f }).search("claude code doctor");
    expect(seen[0]!.url).toBe(TAVILY_URL);
    expect(TAVILY_URL).toBe("https://api.tavily.com/search");
    expect(seen[0]!.init.method).toBe("POST");
    expect(new Headers(seen[0]!.init.headers).get("authorization")).toBe("Bearer tvly-test");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({
      query: "claude code doctor",
      search_depth: "basic",
      max_results: 5,
      include_answer: false,
      include_raw_content: false,
      include_images: false,
    });
  });

  it("maps results to title, url and snippet, keeps only http(s) links and clips long snippets", async () => {
    const { f } = fake({
      results: [
        { title: "Doc", url: "https://example.com/a", content: "x".repeat(2000), score: 0.9 },
        { title: "Bad", url: "javascript:alert(1)", content: "no" },
        { url: "http://example.com/b", content: "plain" },
      ],
    });
    const r = await new TavilySearch({ apiKey: "k", fetch: f }).search("q");
    expect(r.map((x) => x.url)).toEqual(["https://example.com/a", "http://example.com/b"]);
    expect(r[0]!.snippet.length).toBeLessThanOrEqual(600);
    expect(r[1]).toEqual({ title: "http://example.com/b", url: "http://example.com/b", snippet: "plain" });
  });

  it("caps results at 5 even if more come back", async () => {
    const results = Array.from({ length: 9 }, (_, i) => ({ title: `t${i}`, url: `https://e.com/${i}`, content: "c" }));
    const { f } = fake({ results });
    expect(await new TavilySearch({ apiKey: "k", fetch: f }).search("q")).toHaveLength(5);
  });

  it("throws on an http error without echoing the key", async () => {
    const { f } = fake({ detail: "bad key tvly-secret" }, 401);
    const err = await new TavilySearch({ apiKey: "tvly-secret", fetch: f }).search("q").catch((e: Error) => e);
    expect(String(err)).toMatch(/401/);
    expect(String(err)).not.toContain("tvly-secret");
  });

  it("refuses to start without a key", () => {
    expect(() => new TavilySearch({ apiKey: "" })).toThrow(/key/);
  });
});
