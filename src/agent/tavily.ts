import type { SearchProvider, SearchResult } from "./types";

/** https://docs.tavily.com/documentation/api-reference/endpoint/search (checked 2026-10-31). */
export const TAVILY_URL = "https://api.tavily.com/search";
const MAX_RESULTS = 5;
const MAX_SNIPPET = 600;

export type TavilyOptions = { apiKey: string; fetch?: typeof fetch; timeoutMs?: number };

/** Tavily web search, basic depth (1 credit). Results are untrusted data; the agent loop wraps them as such. */
export class TavilySearch implements SearchProvider {
  private readonly apiKey: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor({ apiKey, fetch: f, timeoutMs = 15_000 }: TavilyOptions) {
    if (!apiKey) throw new Error("Tavily API key is missing");
    this.apiKey = apiKey;
    this.doFetch = f ?? ((...a) => fetch(...a));
    this.timeoutMs = timeoutMs;
  }

  async search(q: string): Promise<SearchResult[]> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.doFetch(TAVILY_URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          query: q,
          search_depth: "basic",
          max_results: MAX_RESULTS,
          include_answer: false,
          include_raw_content: false,
          include_images: false,
        }),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`search request failed with status ${res.status}`);
      const body = (await res.json()) as { results?: unknown };
      const raw = Array.isArray(body.results) ? body.results : [];
      const out: SearchResult[] = [];
      for (const r of raw as Record<string, unknown>[]) {
        const url = typeof r?.url === "string" ? r.url : "";
        if (!/^https?:\/\//i.test(url)) continue;
        const title = typeof r.title === "string" && r.title.trim() ? r.title.trim() : url;
        const snippet = typeof r.content === "string" ? r.content.slice(0, MAX_SNIPPET) : "";
        out.push({ title, url, snippet });
        if (out.length === MAX_RESULTS) break;
      }
      return out;
    } catch (e) {
      if (ctl.signal.aborted) throw new Error(`search timed out after ${this.timeoutMs} ms`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}
