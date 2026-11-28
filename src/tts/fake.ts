import type { TtsProvider, TtsResult, TtsWord } from "./types";

export const FAKE_CHARS_PER_SEC = 15.5;
const SAMPLE_RATE = 8000;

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

/** Deterministic fake: speaks 15.5 characters per second and produces silence. */
export class FakeTts implements TtsProvider {
  async synthesize(text: string): Promise<TtsResult> {
    const words: TtsWord[] = [];
    for (const m of text.matchAll(/\S+/g)) {
      const charStart = m.index;
      const charEnd = charStart + m[0].length;
      words.push({
        word: m[0],
        start: charStart / FAKE_CHARS_PER_SEC,
        end: charEnd / FAKE_CHARS_PER_SEC,
        charStart,
        charEnd,
      });
    }
    const durationSec = text.length / FAKE_CHARS_PER_SEC;
    return { audio: silentWav(durationSec), mime: "audio/wav", durationSec, words };
  }
}
