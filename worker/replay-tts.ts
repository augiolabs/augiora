import type { TtsProvider, TtsResult, TtsWord } from "../src/tts/types";

/** Lowercase hex SHA-256 of the UTF-8 text, via the platform's global crypto.subtle. */
export async function textSha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Speech a creator already synthesized for one text, keyed by that text's textSha256. */
export type SpeechFile = {
  textSha256: string;
  mime: string;
  durationSec: number;
  words: TtsWord[];
  /** Path of the audio inside the version, e.g. audio/part-1.mp3; the bytes stay in storage, never here. */
  audio: string;
};

/**
 * A voice that replays uploaded speech instead of calling a paid TTS, so the Worker can compile a version the
 * creator synthesized elsewhere. It never touches audio bytes: synthesize returns only the stored timings.
 */
export class ReplayTts implements TtsProvider {
  constructor(private readonly speech: Map<string, SpeechFile>) {}

  async synthesize(text: string): Promise<TtsResult> {
    const sha = await textSha256(text);
    const file = this.speech.get(sha);
    if (!file)
      throw new Error(`no uploaded speech for this text (sha256 ${sha}); upload a speech/part-N.json made for it`);
    return { audio: new Uint8Array(0), mime: file.mime, durationSec: file.durationSec, words: file.words };
  }
}
