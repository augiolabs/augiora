import type { TtsProvider, TtsResult } from "../src/tts/types";

export type PlatformVoice = { id: string; style: string; model: string };

/**
 * A voice the platform runs: each script goes to POST <api>/api/creator/speak with the creator's token (scope
 * `voice`), and comes back as audio with word times, so a creator needs no voice key. Errors carry the server's own
 * words and never the token.
 */
export class PlatformTts implements TtsProvider {
  constructor(
    private readonly o: { api: string; token: string; language: string; voice: PlatformVoice; fetch?: typeof fetch },
  ) {}

  /** Everything that changes the audio for a given text, for cache keys. Never includes the token. */
  get identity(): string {
    const v = this.o.voice;
    return `platform|${v.id}|${v.model}|${v.style}|${this.o.language}`;
  }

  async synthesize(text: string): Promise<TtsResult> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.api.replace(/\/$/, "")}/api/creator/speak`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.o.token}`, "content-type": "application/json" },
      body: JSON.stringify({ text, language: this.o.language, voice: this.o.voice }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; errors?: string[] };
      const why = body.errors?.join("; ") ?? body.message ?? body.error ?? "";
      throw new Error(`speak: HTTP ${res.status}${why ? `: ${why}` : ""}`);
    }
    const b = (await res.json()) as { mime: string; durationSec: number; words: TtsResult["words"]; audio: string };
    return {
      audio: Uint8Array.from(atob(b.audio), (c) => c.charCodeAt(0)),
      mime: b.mime,
      durationSec: b.durationSec,
      words: b.words,
    };
  }
}
