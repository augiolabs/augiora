import type { RawSpeech, SpeechSynth } from "./types";
import { decodeBase64, splitText } from "./elevenlabs";
import { concatWav, parseWav, wavDuration } from "./wav";

export const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
/** A prebuilt voice and delivery cue used until a creator profile supplies its own (a stored custom voice id works as the voice too). */
export const DEFAULT_GEMINI_VOICE = "Sulafat";
export const DEFAULT_VOICE_STYLE = "Warm, calm, clear teacher; knowledgeable, not salesy.";

const API = "https://generativelanguage.googleapis.com/v1beta/interactions";

export class GeminiTtsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiTtsError";
  }
}

export type GeminiTtsOptions = {
  apiKey: string;
  voice: string;
  model?: string;
  /** A `speech_metadata` style hint; omitted from the request entirely when empty. */
  style?: string;
  maxChars?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

type GeminiContent = { type?: string; mime_type?: string; data?: string };
type GeminiStep = { content?: GeminiContent[] };
type GeminiResponse = { steps?: GeminiStep[]; usage?: { total_input_tokens?: number; total_output_tokens?: number } };

/** Gemini TTS through the Interactions API. Returns audio and duration only; word timings come later from an aligner. */
export class GeminiTts implements SpeechSynth {
  private readonly apiKey: string;
  private readonly voice: string;
  private readonly model: string;
  private readonly style: string;
  private readonly maxChars: number;
  private readonly timeoutMs: number;
  private readonly doFetch: typeof fetch;

  constructor({
    apiKey,
    voice,
    model = GEMINI_TTS_MODEL,
    style = "",
    maxChars = 4000,
    timeoutMs = 120_000,
    fetch: f,
  }: GeminiTtsOptions) {
    if (!apiKey) throw new GeminiTtsError("Gemini TTS API key is missing");
    if (!voice) throw new GeminiTtsError("Gemini TTS voice is missing");
    this.apiKey = apiKey;
    this.voice = voice;
    this.model = model;
    this.style = style;
    this.maxChars = maxChars;
    this.timeoutMs = timeoutMs;
    this.doFetch = f ?? ((...args) => fetch(...args));
  }

  /** Everything that changes the audio for a given text, for cache keys. Never includes the key. */
  get identity(): string {
    return `gemini:${this.model}:${this.voice}:${JSON.stringify(this.style)}`;
  }

  async synthesize(text: string): Promise<RawSpeech> {
    if (!text.trim()) throw new GeminiTtsError("Gemini TTS text is empty");
    const wavs: Uint8Array[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    for (const piece of splitText(text, this.maxChars)) {
      const r = await this.request(piece.text);
      wavs.push(r.audio);
      inputTokens += r.inputTokens;
      outputTokens += r.outputTokens;
    }
    const audio = concatWav(wavs);
    return { audio, mime: "audio/wav", durationSec: wavDuration(audio), usage: { inputTokens, outputTokens } };
  }

  private async request(text: string): Promise<{ audio: Uint8Array; inputTokens: number; outputTokens: number }> {
    const content: Record<string, unknown> = { type: "text", text };
    if (this.style) content.annotations = [{ type: "speech_metadata", style: this.style }];
    const body = {
      model: this.model,
      input: [{ type: "user_input", content: [content] }],
      response_format: { type: "audio", mime_type: "audio/wav", sample_rate: 24000 },
      generation_config: { speech_config: [{ voice: this.voice }] },
    };
    const res = await this.doFetch(API, {
      method: "POST",
      headers: { "x-goog-api-key": this.apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((e) => {
      throw new GeminiTtsError(`Gemini TTS request failed: ${this.redact(e instanceof Error ? e.message : String(e))}`);
    });
    if (!res.ok) {
      const bodyText = this.redact((await res.text().catch(() => "")).slice(0, 300));
      throw new GeminiTtsError(`Gemini TTS request failed: HTTP ${res.status}: ${bodyText}`);
    }
    const j = (await res.json().catch(() => null)) as GeminiResponse | null;
    const data = lastAudioData(j);
    if (!data) throw new GeminiTtsError("Gemini TTS response had no audio");
    const audio = decodeBase64(data);
    try {
      parseWav(audio);
    } catch (e) {
      throw new GeminiTtsError(
        `Gemini TTS response was not valid PCM WAV audio: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return {
      audio,
      inputTokens: j?.usage?.total_input_tokens ?? 0,
      outputTokens: j?.usage?.total_output_tokens ?? 0,
    };
  }

  private redact(s: string): string {
    return s.replaceAll(this.apiKey, "[key]");
  }
}

/** The last content item that carries a base64 `data` and looks like audio. */
function lastAudioData(j: GeminiResponse | null): string | undefined {
  let found: string | undefined;
  for (const step of j?.steps ?? []) {
    for (const item of step.content ?? []) {
      if (
        typeof item.data === "string" &&
        item.data !== "" &&
        (item.type === "audio" || (item.mime_type ?? "").startsWith("audio/"))
      ) {
        found = item.data;
      }
    }
  }
  return found;
}
