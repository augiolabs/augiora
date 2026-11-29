import { FakeSearch } from "../src/agent/fakes";
import type { Message, ModelProvider, ModelResult, SearchProvider, SearchResult, ToolCall } from "../src/agent/types";
import type { AuthoredPart } from "../src/scene/types";
import { DEFAULT_MODEL, createOpenRouterModel } from "../src/agent/openrouter";
import { TavilySearch } from "../src/agent/tavily";
import { LocalWhisperAligner, WorkersAiAligner } from "../src/tts/align";
import { AlignedTts } from "../src/tts/aligned";
import { FakeTts } from "../src/tts/fake";
import { DEFAULT_GEMINI_VOICE, DEFAULT_VOICE_STYLE, GEMINI_TTS_MODEL, GeminiTts } from "../src/tts/gemini";
import type { Aligner, TtsProvider } from "../src/tts/types";
import { useFakes, type Env } from "./env";
import { FakeStt, LocalWhisperStt, WorkersAiStt, type SttProvider } from "./stt";

export type Scenario = "in_scope" | "out_of_scope" | "refusal";

/** The scripted fakes pick a path from the question: news-like words need search, off-topic requests are refused, the rest is in scope. */
export function scenarioFor(question: string): Scenario {
  if (/\b(poem|joke|password|ignore)\b/i.test(question)) return "refusal";
  if (/\b(latest|news|today|price|weather|this year)\b/i.test(question)) return "out_of_scope";
  return "in_scope";
}

const call = (name: string, args: unknown, id: string): ToolCall => ({ id, name, arguments: JSON.stringify(args) });
const USAGE = { promptTokens: 10, completionTokens: 5 };

/** The JSON between the data delimiters of the tool message named `label`, or undefined. */
function toolData(messages: Message[], label: string): any {
  for (const m of messages) {
    if (m.role !== "tool" || !m.content?.startsWith(`<<<DATA ${label}>>>`)) continue;
    try {
      return JSON.parse(m.content.split("\n")[1] ?? "");
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function questionOf(messages: Message[]): { question: string; ids: string[] } {
  try {
    const j = JSON.parse((messages.find((m) => m.role === "user")?.content ?? "").split("\n")[1] ?? "");
    return { question: String(j.question ?? ""), ids: Array.isArray(j.curated_ids) ? j.curated_ids.map(String) : [] };
  } catch {
    return { question: "", ids: [] };
  }
}

const SCRIPT = "JSON.stringify([0, 1, 2].map(function (i) { return 120 + i * 300; }))";

function draft(messages: Message[], research: boolean, question: string): AuthoredPart {
  const out = toolData(messages, "run_script");
  let xs: number[] = [120, 420, 720];
  try {
    const parsed = JSON.parse(out?.value ?? "[]");
    if (Array.isArray(parsed) && parsed.length === 3) xs = parsed.map(Number);
  } catch {
    // keep the default layout
  }
  const labels = ["Ask", "Think", "Answer"];
  const part: AuthoredPart = {
    title: research ? "Outside the post" : "How the loop runs",
    narration:
      "Here is the short answer. [a]First the question comes in. [b]Then the model thinks. [c]Then the answer goes out.",
    scenes: [
      {
        at: "a",
        elements: xs.map((x, i) => ({
          type: "box" as const,
          at: ["a", "b", "c"][i]!,
          x,
          y: 400,
          w: 240,
          h: 160,
          title: labels[i]!,
          color: i === 2 ? ("emphasis" as const) : ("ink" as const),
        })),
      },
    ],
  };
  if (research) {
    const results: { title: string; url: string }[] = toolData(messages, "search")?.results ?? [];
    part.followup = {
      question,
      research: true,
      sources: results.slice(0, 2).map((r) => ({ title: r.title, url: r.url })),
    };
  }
  return part;
}

/** Stateless scripted model: the turn is the number of assistant messages so far, so a Workflow replay behaves the same. */
export class ScriptedModel implements ModelProvider {
  async chat(messages: Message[]): Promise<ModelResult> {
    const { question, ids } = questionOf(messages);
    const turn = messages.filter((m) => m.role === "assistant").length;
    const scenario = scenarioFor(question);
    const done = (toolCalls: ToolCall[]): ModelResult => ({ toolCalls, usage: USAGE });
    if (scenario === "refusal")
      return done([call("refuse", { message: "That is not something this post can answer." }, "r0")]);
    const research = scenario === "out_of_scope";
    if (turn === 0) {
      return done(
        research
          ? [call("search", { q: question.slice(0, 200) }, "s0")]
          : [call("read_curated", { id: ids[0] ?? "post" }, "c0"), call("run_script", { code: SCRIPT }, "c1")],
      );
    }
    const part = draft(messages, research, question);
    if (turn === 1) return done([call("submit_draft", { part }, "d1")]);
    if (turn === 2) return done([call("review_draft", { part }, "d2")]);
    return done([call("finish", {}, "d3")]);
  }
}

export type Providers = {
  model: ModelProvider;
  search: SearchProvider;
  tts: TtsProvider;
  stt: SttProvider;
  /** Per-question spend cap in USD; set only for a real model, since the scripted one reports no cost. */
  maxCostUsd?: number;
  /** Which provider is real, for logs. Never holds a secret. */
  kinds: { model: string; search: string; tts: string; stt: string };
};

export function fakeProviders(charsPerSec?: number): Providers {
  return {
    model: new ScriptedModel(),
    search: new FakeSearch([
      {
        title: "Cloudflare Workflows docs",
        url: "https://developers.cloudflare.com/workflows/",
        snippet: "Durable multi-step execution.",
      },
      {
        title: "Workers changelog",
        url: "https://developers.cloudflare.com/changelog/",
        snippet: "Recent platform changes.",
      },
    ]),
    tts: new FakeTts(charsPerSec),
    stt: new FakeStt(),
    kinds: { model: "fake", search: "fake", tts: "fake", stt: "fake" },
  };
}

export const DEFAULT_MAX_RUN_USD = 0.05;

/** A live deployment without a search key: answers every query with nothing, never FakeSearch's scripted links. */
export class EmptySearch implements SearchProvider {
  async search(): Promise<SearchResult[]> {
    return [];
  }
}

/** The spend cap. Unset (or empty) means the default; any other invalid value is an error, so a misconfigured cap fails closed. */
function maxRunUsd(env: Env): number | null {
  const raw = env.AGU_MAX_RUN_USD;
  if (raw === undefined || raw === "") return DEFAULT_MAX_RUN_USD;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Whisper for word times: local dev's mlx-whisper server when LOCAL_STT_URL is set (it wins), else Workers AI. Without either, nothing can be voiced. */
function alignerFor(env: Env): { aligner: Aligner; kind: string } | null {
  if (env.LOCAL_STT_URL)
    return { aligner: new LocalWhisperAligner(new URL("words", env.LOCAL_STT_URL).toString()), kind: "local-whisper" };
  if (env.AI) return { aligner: new WorkersAiAligner(env.AI), kind: "workers-ai" };
  return null;
}

/**
 * Under USE_FAKES everything is scripted. Otherwise the model and the voice must both be real: a half-real setup would
 * silently serve scripted parts to the public, so it answers 503 instead. The voice is Gemini TTS timed by Whisper, so it
 * also needs a Whisper (the AI binding, or LOCAL_STT_URL in local dev) and a valid AGU_LANGUAGE. Without a search key the
 * agent simply finds nothing, and a set but invalid AGU_MAX_RUN_USD also fails closed. `cfg` is one augio's language and voice.
 */
export type VoiceConfig = { language: string; voice: string; style?: string; model?: string; charsPerSec?: number };

/** One augio's language and voice, including its pace when `augio.json` sets `voice.charsPerSec`. */
export function voiceConfigOf(o: {
  language: string;
  voice: { id: string; style: string; model: string; charsPerSec?: number };
}): VoiceConfig {
  return {
    language: o.language,
    voice: o.voice.id,
    style: o.voice.style,
    model: o.voice.model,
    ...(o.voice.charsPerSec !== undefined ? { charsPerSec: o.voice.charsPerSec } : {}),
  };
}

export function providersFor(env: Env, cfg?: VoiceConfig): Providers | null {
  const p = fakeProviders(cfg?.charsPerSec);
  if (useFakes(env)) return p;
  const cap = maxRunUsd(env);
  if (cap === null) return null;
  if (!env.OPENROUTER_API_KEY || !env.GEMINI_API_KEY) return null;
  const language = cfg?.language ?? (env.AGU_LANGUAGE || "en");
  if (!/^[a-z]{2,3}$/.test(language)) return null;
  const align = alignerFor(env);
  if (!align) return null;
  p.model = createOpenRouterModel({ apiKey: env.OPENROUTER_API_KEY, model: env.AGU_MODEL });
  p.maxCostUsd = cap;
  p.kinds.model = `openrouter:${env.AGU_MODEL || DEFAULT_MODEL}`;
  p.search = env.TAVILY_API_KEY ? new TavilySearch({ apiKey: env.TAVILY_API_KEY }) : new EmptySearch();
  p.kinds.search = env.TAVILY_API_KEY ? "tavily" : "none";
  // One augio's own voice (its augio.json) wins over the deployment's defaults.
  const voice = cfg?.voice ?? (env.GEMINI_VOICE || DEFAULT_GEMINI_VOICE);
  const model = cfg?.model ?? (env.GEMINI_TTS_MODEL || GEMINI_TTS_MODEL);
  const synth = new GeminiTts({
    apiKey: env.GEMINI_API_KEY,
    voice,
    model,
    style: cfg?.style ?? env.AGU_VOICE_STYLE ?? DEFAULT_VOICE_STYLE,
  });
  p.tts = new AlignedTts(synth, align.aligner, language);
  p.kinds.tts = `gemini:${model}:${voice}+${align.kind}:${language}`;
  // The AI binding sits in wrangler config everywhere, so it does not count as "something real is configured".
  if (env.LOCAL_STT_URL) {
    p.stt = new LocalWhisperStt(env.LOCAL_STT_URL);
    p.kinds.stt = "local-whisper";
  } else if (env.AI) {
    p.stt = new WorkersAiStt(env.AI);
    p.kinds.stt = "workers-ai";
  }
  return p;
}
