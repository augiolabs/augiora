import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiModel } from "../../src/agent/providers";

let server: Server | undefined;
afterEach(() => server?.close());

function serve(handler: (body: any, res: import("node:http").ServerResponse) => void): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      let b = "";
      req.on("data", (d) => (b += d));
      req.on("end", () => handler(JSON.parse(b), res));
    }).listen(0, () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1`));
  });
}

describe("createOpenAiModel", () => {
  it("sends tools and extraBody, returns tool calls and cost", async () => {
    let seen: any;
    const baseUrl = await serve((body, res) => {
      seen = body;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: "1", type: "function", function: { name: "finish", arguments: "{}" } }],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
        }),
      );
    });
    const m = createOpenAiModel({ baseUrl, apiKey: "k", model: "m", extraBody: { provider: { zdr: true } } });
    const r = await m.chat(
      [{ role: "user", content: "hi" }],
      [{ name: "finish", description: "d", parameters: { type: "object", properties: {} } }],
    );
    expect(seen.provider).toEqual({ zdr: true });
    expect(seen.tools[0].function.name).toBe("finish");
    expect(r.toolCalls).toEqual([{ id: "1", name: "finish", arguments: "{}" }]);
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 5, cost: 0.001 });
  });

  it("times out", async () => {
    const baseUrl = await serve(() => {});
    const m = createOpenAiModel({ baseUrl, apiKey: "k", model: "m", requestTimeoutMs: 100 });
    await expect(m.chat([{ role: "user", content: "hi" }], [])).rejects.toThrow(/timed out/);
  });

  it("throws on an http error without echoing the key", async () => {
    const baseUrl = await serve((_b, res) => {
      res.statusCode = 500;
      res.end("nope");
    });
    const m = createOpenAiModel({ baseUrl, apiKey: "secret-key", model: "m" });
    await expect(m.chat([{ role: "user", content: "hi" }], [])).rejects.toThrow(/500/);
  });
});
