import type { TtsProvider, TtsResult, TtsWord } from "./types";
import { TtsTimingError } from "./types";

const API = "https://api.elevenlabs.io/v1/text-to-speech";

/** Per-request character limits from https://elevenlabs.io/docs/models (checked 2026-10-31). */
const MODEL_LIMITS: Record<string, number> = {
  eleven_v4: 10_000,
  eleven_multilingual_v2: 10_000,
  eleven_v3: 5_000,
  eleven_flash_v2_5: 40_000,
  eleven_turbo_v2_5: 40_000,
  eleven_flash_v2: 30_000,
};

/** ElevenLabs `voice_settings`, in the API's own field names. */
export type VoiceSettings = {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  use_speaker_boost?: boolean;
  speed?: number;
};

/** The narrator the owner chose on 2026-10-31 ("agu narrator v0"); the build and the worker both use it. The voice id comes from ELEVENLABS_VOICE_ID. */
export const NARRATOR = {
  modelId: "eleven_v4",
  voiceSettings: { stability: 0.65, similarity_boost: 0.75 },
} as const satisfies { modelId: string; voiceSettings: VoiceSettings };

export type ElevenLabsOptions = {
  apiKey: string;
  voiceId: string;
  /** Defaults to NARRATOR.modelId. */
  modelId?: string;
  /** Defaults to NARRATOR.voiceSettings. */
  voiceSettings?: VoiceSettings;
  fetch?: typeof fetch;
  /** Characters per request; defaults to the model's documented limit (5000 for unknown models). */
  maxChars?: number;
};

type Alignment = {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
};
type Response = { audio_base64?: string; alignment?: Alignment | null };

export class ElevenLabsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ElevenLabsError";
  }
}

/** ElevenLabs text to speech with per-character timestamps, grouped into words. Works in Node and Workers. */
export class ElevenLabsTts implements TtsProvider {
  readonly voiceId: string;
  readonly modelId: string;
  readonly voiceSettings: VoiceSettings;
  private readonly apiKey: string;
  private readonly doFetch: typeof fetch;
  private readonly maxChars: number;

  constructor({
    apiKey,
    voiceId,
    modelId = NARRATOR.modelId,
    voiceSettings = NARRATOR.voiceSettings,
    fetch: f,
    maxChars,
  }: ElevenLabsOptions) {
    if (!apiKey) throw new ElevenLabsError("ElevenLabs API key is missing");
    if (!voiceId) throw new ElevenLabsError("ElevenLabs voice id is missing");
    this.apiKey = apiKey;
    this.voiceId = voiceId;
    this.modelId = modelId;
    this.voiceSettings = { ...voiceSettings };
    this.doFetch = f ?? ((...a) => fetch(...a));
    this.maxChars = maxChars ?? MODEL_LIMITS[modelId] ?? 5_000;
  }

  /** Everything that changes the audio for a given text, for cache keys. Never includes the key. */
  get identity(): string {
    return `elevenlabs:${this.voiceId}:${this.modelId}:${JSON.stringify(this.voiceSettings)}`;
  }

  async synthesize(text: string): Promise<TtsResult> {
    const audio: Uint8Array[] = [];
    const words: TtsWord[] = [];
    let offsetSec = 0;
    for (const chunk of splitText(text, this.maxChars)) {
      const r = await this.request(chunk.text);
      for (const w of r.words) {
        words.push({
          ...w,
          start: w.start + offsetSec,
          end: w.end + offsetSec,
          charStart: w.charStart + chunk.start,
          charEnd: w.charEnd + chunk.start,
        });
      }
      audio.push(r.audio);
      offsetSec += r.durationSec;
    }
    return { audio: concat(audio), mime: "audio/mpeg", durationSec: offsetSec, words };
  }

  private async request(text: string): Promise<{ audio: Uint8Array; durationSec: number; words: TtsWord[] }> {
    const url = `${API}/${encodeURIComponent(this.voiceId)}/with-timestamps?output_format=mp3_44100_128`;
    const res = await this.doFetch(url, {
      method: "POST",
      headers: { "xi-api-key": this.apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ text, model_id: this.modelId, voice_settings: this.voiceSettings }),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).replaceAll(this.apiKey, "[key]").slice(0, 300);
      throw new ElevenLabsError(`ElevenLabs request failed: HTTP ${res.status}${body ? `: ${body}` : ""}`);
    }
    const j = (await res.json()) as Response;
    if (typeof j.audio_base64 !== "string" || j.audio_base64 === "")
      throw new ElevenLabsError("ElevenLabs response had no audio_base64");
    const audio = decodeBase64(j.audio_base64);
    const words = wordsFromAlignment(text, j.alignment);
    const lastEnd = words.length ? words[words.length - 1]!.end : 0;
    return { audio, durationSec: Math.max(mp3Duration(audio) ?? 0, lastEnd), words };
  }
}

/** Groups per-character timings into whitespace-separated words; `alignment` must spell out `text` exactly. */
export function wordsFromAlignment(text: string, a: Alignment | null | undefined): TtsWord[] {
  if (!a || !Array.isArray(a.characters)) throw new TtsTimingError("ElevenLabs returned no alignment");
  const { characters: cs, character_start_times_seconds: st, character_end_times_seconds: en } = a;
  if (!Array.isArray(st) || !Array.isArray(en) || st.length !== cs.length || en.length !== cs.length) {
    throw new TtsTimingError("ElevenLabs alignment arrays have different lengths");
  }
  if (cs.join("") !== text) throw new TtsTimingError("ElevenLabs alignment does not match the synthesized text");
  const words: TtsWord[] = [];
  let cur: TtsWord | null = null;
  let at = 0;
  for (let i = 0; i < cs.length; i++) {
    const ch = cs[i]!;
    const s = st[i]!;
    const e = en[i]!;
    if (!Number.isFinite(s) || !Number.isFinite(e))
      throw new TtsTimingError("ElevenLabs alignment has a non-numeric time");
    if (/^\s+$/.test(ch)) {
      cur = null;
    } else if (cur) {
      cur.word += ch;
      cur.end = Math.max(cur.end, e);
      cur.charEnd = at + ch.length;
    } else {
      cur = { word: ch, start: s, end: e, charStart: at, charEnd: at + ch.length };
      words.push(cur);
    }
    at += ch.length;
  }
  return words;
}

/** Splits text into pieces of at most `max` characters, on sentence ends when possible, else on whitespace. */
export function splitText(text: string, max: number): { text: string; start: number }[] {
  if (text.length <= max) return [{ text, start: 0 }];
  const out: { text: string; start: number }[] = [];
  let start = 0;
  while (start < text.length) {
    while (start < text.length && /\s/.test(text[start]!)) start++;
    if (start >= text.length) break;
    if (text.length - start <= max) {
      out.push({ text: text.slice(start).trimEnd(), start });
      break;
    }
    const window = text.slice(start, start + max + 1);
    let cut = -1;
    for (const m of window.matchAll(/[.!?…]["')\]]*(?=\s)/g)) cut = m.index + m[0].length;
    if (cut <= 0) cut = window.search(/\s\S*$/);
    if (cut <= 0) cut = max;
    out.push({ text: text.slice(start, start + cut).trimEnd(), start });
    start += cut;
  }
  return out;
}

/** Base64 to bytes without Node's Buffer, so it runs in Workers too. */
export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Duration of an MPEG layer III stream by walking its frame headers, or undefined if it is not one. */
export function mp3Duration(b: Uint8Array): number | undefined {
  let i = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33 && b.length >= 10) {
    i = 10 + ((b[6]! << 21) | (b[7]! << 14) | (b[8]! << 7) | b[9]!);
  }
  let sec = 0;
  let frames = 0;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff || (b[i + 1]! & 0xe0) !== 0xe0) {
      i++;
      continue;
    }
    const version = (b[i + 1]! >> 3) & 3;
    const layer = (b[i + 1]! >> 1) & 3;
    const brIdx = b[i + 2]! >> 4;
    const srIdx = (b[i + 2]! >> 2) & 3;
    const pad = (b[i + 2]! >> 1) & 1;
    const rate = RATES[version]?.[srIdx];
    const kbps = (version === 3 ? BITRATES_V1_L3 : BITRATES_V2_L3)[brIdx];
    if (layer !== 1 || version === 1 || !rate || !kbps) {
      i++;
      continue;
    }
    const samples = version === 3 ? 1152 : 576;
    const len = Math.floor(((samples / 8) * kbps * 1000) / rate) + pad;
    sec += samples / rate;
    frames++;
    i += len;
  }
  return frames > 0 ? sec : undefined;
}
