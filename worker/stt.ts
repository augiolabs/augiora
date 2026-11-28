/** Speech-to-text behind an interface: Cloudflare Workers AI Whisper when deployed, local mlx-whisper in real-mode dev, a fixed fake otherwise. */
export interface SttProvider {
  /** The spoken text, or "" when the recording held no speech. */
  transcribe(audio: ArrayBuffer, mime: string, language?: string): Promise<string>;
}

export class FakeStt implements SttProvider {
  static readonly TEXT = "What does the agent loop do?";
  async transcribe(): Promise<string> {
    return FakeStt.TEXT;
  }
}

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Base64 without blowing the argument limit of String.fromCharCode on large recordings. */
export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** What Whisper says over silence or room noise, per language; a transcript made only of these is no question. */
const NOISE_EN = new Set([
  "you",
  "thank you",
  "thanks",
  "thank you very much",
  "thank you so much",
  "thanks for watching",
  "thank you for watching",
  "thank you so much for watching",
  "bye",
  "bye bye",
  "okay",
  "ok",
  "so",
  "um",
  "uh",
  "hmm",
  "oh",
  "music",
  "applause",
  "silence",
  "laughter",
  "blank audio",
  "subtitles by the amaraorg community",
]);

const NOISE_OTHER: Record<string, Set<string>> = {
  hu: new Set(["köszönöm", "köszönöm szépen", "viszlát", "viszontlátásra", "zene", "taps"]),
  es: new Set([
    "gracias",
    "muchas gracias",
    "gracias por ver el video",
    "adiós",
    "música",
    "aplausos",
    "subtítulos por la comunidad de amaraorg",
  ]),
};

export function isNoiseTranscript(text: string, language = "en"): boolean {
  const NOISE = NOISE_OTHER[language] ?? NOISE_EN;
  const sentences = text
    .toLowerCase()
    .replace(/amara\.org/g, "amaraorg") // the dot is not a sentence end
    .split(/[.!?]+/)
    .map((s) =>
      s
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((s) => s !== "");
  return sentences.every((s) => NOISE.has(s));
}

/**
 * Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo` through the AI binding. The audio goes as base64
 * (the model's documented string input); MediaRecorder's webm/opus and mp4/aac are both decoded by the model.
 */
export class WorkersAiStt implements SttProvider {
  constructor(private readonly ai: Ai) {}

  async transcribe(audio: ArrayBuffer, _mime?: string, language?: string): Promise<string> {
    const out = (await this.ai.run(WHISPER_MODEL, {
      audio: toBase64(new Uint8Array(audio)),
      task: "transcribe",
      vad_filter: true,
      condition_on_previous_text: false,
      ...(language ? { language } : {}),
    })) as { text?: unknown };
    const text = typeof out?.text === "string" ? out.text.trim() : "";
    return isNoiseTranscript(text, language) ? "" : text;
  }
}

/**
 * Local dev only: `scripts/local-whisper.py` (mlx-whisper on this Mac) at LOCAL_STT_URL. The raw recording goes as the
 * body with its own content type; the server answers {text}.
 */
export class LocalWhisperStt implements SttProvider {
  constructor(
    private readonly url: string,
    private readonly doFetch: typeof fetch = (...a) => fetch(...a),
  ) {}

  async transcribe(audio: ArrayBuffer, mime: string): Promise<string> {
    const res = await this.doFetch(this.url, {
      method: "POST",
      headers: { "content-type": mime || "application/octet-stream" },
      body: audio,
    });
    if (!res.ok) throw new Error(`local whisper answered ${res.status}`);
    const out = (await res.json()) as { text?: unknown };
    const text = typeof out?.text === "string" ? out.text.trim() : "";
    return isNoiseTranscript(text) ? "" : text;
  }
}
