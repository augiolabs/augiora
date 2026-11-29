import type { TtsProvider, TtsResult, TtsWord } from "./types";

/** Spoken characters per second of the scripted voice, and the pace when an augio sets none. */
export const FAKE_CHARS_PER_SEC = 15.5;

/**
 * Inclusive window for `voice.charsPerSec`. 8 is a slow reading and 25 is quicker than a brisk narrator, so a
 * value outside it is almost certainly a typo (a words-per-minute figure, or the default written one place off).
 * English at about 6 characters a word puts the issue's calm 120 wpm near 12 and its fast 170 wpm near 17.
 */
export const CHARS_PER_SEC = { min: 8, max: 25 } as const;

const SAMPLE_RATE = 8000;

/** The pace to time with: the augio's rate, or the default when it set none. */
export function speakingRate(charsPerSec?: number): number {
  return charsPerSec ?? FAKE_CHARS_PER_SEC;
}

/** Why `voice.charsPerSec` cannot be used, or null when it is omitted or inside the window. */
export function charsPerSecError(v: unknown): string | null {
  if (v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < CHARS_PER_SEC.min || v > CHARS_PER_SEC.max)
    return `voice.charsPerSec must be a number from ${CHARS_PER_SEC.min} to ${CHARS_PER_SEC.max} spoken characters per second, or be omitted`;
  return null;
}

/** Silent 16-bit mono PCM WAV of the given length. */
function silentWav(durationSec: number): Uint8Array {
  const samples = Math.ceil(durationSec * SAMPLE_RATE);
  const dataLen = samples * 2;
  const buf = new Uint8Array(44 + dataLen);
  const v = new DataView(buf.buffer);
  const tag = (o: number, s: string) => [...s].forEach((c, i) => (buf[o + i] = c.charCodeAt(0)));
  tag(0, "RIFF");
  v.setUint32(4, 36 + dataLen, true);
  tag(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, dataLen, true);
  return buf;
}

/**
 * Deterministic silent voice. It speaks `charsPerSec` characters per second (default 15.5), which is the same
 * clock `estimateSeconds` uses, so a frame sheet and the length check agree with the augio's pace.
 */
export class FakeTts implements TtsProvider {
  private readonly charsPerSec: number;

  constructor(charsPerSec: number = FAKE_CHARS_PER_SEC) {
    if (!Number.isFinite(charsPerSec) || charsPerSec <= 0)
      throw new Error(`charsPerSec must be a finite number above 0, not ${String(charsPerSec)}`);
    this.charsPerSec = charsPerSec;
  }

  async synthesize(text: string): Promise<TtsResult> {
    const words: TtsWord[] = [];
    for (const m of text.matchAll(/\S+/g)) {
      const charStart = m.index;
      const charEnd = charStart + m[0].length;
      words.push({
        word: m[0],
        start: charStart / this.charsPerSec,
        end: charEnd / this.charsPerSec,
        charStart,
        charEnd,
      });
    }
    const durationSec = text.length / this.charsPerSec;
    return { audio: silentWav(durationSec), mime: "audio/wav", durationSec, words };
  }
}
