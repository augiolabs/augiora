import { alignWords } from "./align";
import type { Aligner, SpeechSynth, TtsProvider, TtsResult } from "./types";
import { downsampleWav } from "./wav";

/** Speech recognition does not need more than 16 kHz, and a smaller upload keeps long narrations well under request limits. */
const ASR_RATE = 16_000;

/**
 * A `TtsProvider` made from a voice that returns no word timings plus a speech recogniser: the audio is transcribed with
 * word times and the words are mapped back onto the exact text that was synthesized, so `charStart`/`charEnd` index into
 * it and markers can be placed. Throws `TtsTimingError` when too little of the script is recognised.
 */
export class AlignedTts implements TtsProvider {
  constructor(
    private readonly synth: SpeechSynth,
    private readonly aligner: Aligner,
    /** BCP-47 primary tag of the narration ("en", "hu", "es"); Whisper needs it to place word times. */
    private readonly language: string,
  ) {}

  /** Everything that changes the audio or its timings for a given text, for cache keys. Never includes a key. */
  get identity(): string {
    return `${this.synth.identity}|${this.aligner.identity}|${this.language}`;
  }

  async synthesize(text: string): Promise<TtsResult> {
    const speech = await this.synth.synthesize(text);
    const forAsr = speech.mime === "audio/wav" ? downsampleWav(speech.audio, ASR_RATE) : speech.audio;
    const asr = await this.aligner.transcribeWords(forAsr, speech.mime, this.language);
    const words = alignWords(text, asr);
    const lastEnd = words.length ? words[words.length - 1]!.end : 0;
    return { audio: speech.audio, mime: speech.mime, durationSec: Math.max(speech.durationSec, lastEnd), words };
  }
}
