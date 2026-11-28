import { createOpenAiModel } from "./providers";
import type { ModelProvider } from "./types";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** DeepSeek V4.1 Flash, the owner's preferred follow-up model (q16). Override with AGU_MODEL. */
export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
/** Zero-data-retention providers only, and the cost of each call in `usage` so the spend cap can work. */
export const OPENROUTER_EXTRA_BODY = { provider: { zdr: true }, usage: { include: true } } as const;

export type OpenRouterOptions = {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
};

export function createOpenRouterModel({
  apiKey,
  model,
  baseUrl,
  fetch: f,
  requestTimeoutMs,
}: OpenRouterOptions): ModelProvider {
  return createOpenAiModel({
    baseUrl: baseUrl ?? OPENROUTER_BASE_URL,
    apiKey,
    model: model || DEFAULT_MODEL,
    extraBody: structuredClone(OPENROUTER_EXTRA_BODY) as Record<string, unknown>,
    ...(f ? { fetch: f } : {}),
    ...(requestTimeoutMs ? { requestTimeoutMs } : {}),
  });
}
