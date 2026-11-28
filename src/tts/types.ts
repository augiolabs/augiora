export type TtsWord = { word: string; start: number; end: number; charStart: number; charEnd: number };

export type TtsResult = {
  audio: Uint8Array;
  mime: string;
  durationSec: number;
  /** Word timings in seconds; charStart/charEnd index into the text that was synthesized. */
  words: TtsWord[];
};

export interface TtsProvider {
  synthesize(text: string): Promise<TtsResult>;
}

/** Speech from a provider that returns no word timings; an `Aligner` supplies them (see `AlignedTts`). */
export type RawSpeech = {
  audio: Uint8Array;
  mime: string;
  durationSec: number;
  /** Provider-reported billable usage of this call, when the provider reports it. */
  usage?: { inputTokens: number; outputTokens: number };
};

export interface SpeechSynth {
  synthesize(text: string): Promise<RawSpeech>;
  /** Everything that changes the audio for a given text, for cache keys. Never includes a key. */
  readonly identity: string;
}

/** One recognised word with its time in seconds, as speech recognition reports it. */
export type AsrWord = { word: string; start: number; end: number };

/** Recognises the words of a recording with their times. `language` is a BCP-47 primary tag such as "en" or "hu". */
export interface Aligner {
  transcribeWords(audio: Uint8Array, mime: string, language: string): Promise<AsrWord[]>;
  /** For cache keys. Never includes a key. */
  readonly identity: string;
}

/** The provider returned no usable word timings, so markers cannot be placed. */
export class TtsTimingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TtsTimingError";
  }
}
