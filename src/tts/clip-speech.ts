/** Align a recording against its transcript. Web APIs only, so `compilePart` can import it from the Worker. */
import { alignWords } from "./align";
import type { Aligner, TtsResult } from "./types";
import { TtsTimingError } from "./types";
import { downsampleWav } from "./wav";

/** Speech recognition does not need more than 16 kHz. */
const ASR_RATE = 16_000;

/**
 * How far the aligned transcript may run past the recording, and how far an uploaded speech file's duration may
 * differ from the clip, before the part is refused. A breath after the last word stays inside this.
 */
export const SPEECH_DURATION_SLOP = 0.5;

export type ClipSpeechInput = {
  aligner: Aligner;
  /** Extracted audio of the speech clip. WAV is downsampled to 16 kHz before alignment; other types are sent as they are. */
  audio: Uint8Array;
  mime: string;
  /** BCP-47 primary tag, such as "en". */
  language: string;
};

/**
 * Times `text` (the transcript, markers already removed) against a recording and returns that recording's bytes.
 * Duration is the recording's length, or the last word when alignment runs slightly past the last frame.
 * Throws `TtsTimingError` when too little of the transcript is recognised, or the words run more than
 * `SPEECH_DURATION_SLOP` past the recording.
 */
export async function alignRecording(
  text: string,
  speech: ClipSpeechInput & { durationSec: number },
): Promise<TtsResult> {
  const forAsr = speech.mime === "audio/wav" ? downsampleWav(speech.audio, ASR_RATE) : speech.audio;
  const asr = await speech.aligner.transcribeWords(forAsr, speech.mime, speech.language);
  const words = alignWords(text, asr);
  const lastEnd = words.length ? words[words.length - 1]!.end : 0;
  if (lastEnd - speech.durationSec > SPEECH_DURATION_SLOP) {
    throw new TtsTimingError(
      `the transcript runs ${(lastEnd - speech.durationSec).toFixed(2)}s past the ${speech.durationSec}s recording`,
    );
  }
  return {
    audio: speech.audio,
    mime: speech.mime,
    durationSec: Math.max(speech.durationSec, lastEnd),
    words,
  };
}
