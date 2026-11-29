// Live check of the follow-up agent against a real model. Run by hand: npm run test:live -- --model <id>
// Never part of `npm test`. The key is read from .dev.vars only here, when this script runs.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "../src/agent/loop";
import { readCurated } from "./content-index";
import { createOpenRouterModel } from "../src/agent/openrouter";
import type { ModelProvider, SearchProvider } from "../src/agent/types";

const BUDGET_USD = 0.5;
const QUESTIONS = [
  "What is the one thing I should do first to get started?",
  "How is this different from just asking a chatbot in a browser tab?",
  "What does the latest official documentation say about installing it?",
];

const FAKE_RESULTS = [
  {
    title: "Claude Code overview",
    url: "https://docs.anthropic.com/en/docs/claude-code/overview",
    snippet: "Claude Code is an agentic coding tool that lives in your terminal.",
  },
  {
    title: "Claude Code quickstart",
    url: "https://docs.anthropic.com/en/docs/claude-code/quickstart",
    snippet: "Install Claude Code, log in, and start your first session in a project directory.",
  },
];

class StopRun extends Error {}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readKey(root: string): string | undefined {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const f = join(root, ".dev.vars");
  if (!existsSync(f)) return undefined;
  const line = readFileSync(f, "utf8")
    .split("\n")
    .find((l) => l.startsWith("OPENROUTER_API_KEY="));
  return (
    line
      ?.slice("OPENROUTER_API_KEY=".length)
      .trim()
      .replace(/^["']|["']$/g, "") || undefined
  );
}

/** Stops the run when spend passes the budget or when a response does not report its cost. */
function budgeted(inner: ModelProvider, total: { spent: number }): ModelProvider {
  return {
    async chat(messages, tools) {
      const r = await inner.chat(messages, tools);
      if (typeof r.usage.cost !== "number")
        throw new StopRun("response had no usage.cost; cannot enforce the budget, stopping");
      total.spent += r.usage.cost;
      if (total.spent > BUDGET_USD)
        throw new StopRun(`total cost $${total.spent.toFixed(4)} passed the $${BUDGET_USD} limit, stopping`);
      return r;
    },
  };
}

/** The key goes only to openrouter.ai over https, or to a local fake server. */
function keyAllowed(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    if (u.protocol === "https:" && u.hostname === "openrouter.ai") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export async function main(root: string, argv = process.argv.slice(2)) {
  const model = arg(argv, "--model");
  if (!model) {
    console.error("usage: npm run test:live -- --model <openrouter model id> [--base-url <url>]");
    process.exitCode = 2;
    return;
  }
  const key = readKey(root);
  if (!key) {
    console.log("OPENROUTER_API_KEY is not set (env or .dev.vars); skipping the live test.");
    return;
  }
  const baseUrl = arg(argv, "--base-url") ?? process.env.AGU_LIVE_BASE_URL ?? "https://openrouter.ai/api/v1";
  if (!keyAllowed(baseUrl)) {
    console.error(`refusing to send the key to ${baseUrl}: only https://openrouter.ai or a localhost url is allowed`);
    process.exitCode = 2;
    return;
  }
  const curated = readCurated(root, process.env.AGU_SLUG || "stand-in");
  const search: SearchProvider = { search: async () => FAKE_RESULTS };
  const outDir = join(root, ".superpowers/live");
  mkdirSync(outDir, { recursive: true });

  const total = { spent: 0 };
  const results: unknown[] = [];
  for (const [i, question] of QUESTIONS.entries()) {
    const m = budgeted(createOpenRouterModel({ baseUrl, apiKey: key, model }), total);
    try {
      const r = await runAgent(
        { question, files: curated.map((d) => ({ path: `notes/${d.id}.md`, text: d.text })) },
        { model: m, search },
      );
      console.log(
        `#${i + 1} ${r.kind}  calls=${r.usage.calls} tokens=${r.usage.promptTokens}+${r.usage.completionTokens} total=$${total.spent.toFixed(4)}`,
      );
      results.push({ question, ...r });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.log(`#${i + 1} stopped: ${msg}`);
      results.push({ question, stopped: msg, totalCost: total.spent });
      if (e instanceof StopRun) break;
    }
  }
  const file = join(
    outDir,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${model.replace(/[^\w.-]+/g, "_")}.json`,
  );
  writeFileSync(file, JSON.stringify({ model, baseUrl, results }, null, 2));
  console.log(`wrote ${file}`);
}
