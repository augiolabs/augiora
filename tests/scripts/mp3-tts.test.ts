import { describe, expect, it } from "vitest";
import { Mp3Tts } from "../../scripts/mp3-tts";
import { mp3Duration } from "../../src/tts/elevenlabs";
import type { TtsProvider, TtsResult } from "../../src/tts/types";
import { makeWav } from "../../src/tts/wav";

const tone = (sec: number): Uint8Array => {
  const pcm = new Uint8Array(24_000 * 2 * sec);
  const dv = new DataView(pcm.buffer);
  for (let i = 0; i < 24_000 * sec; i++)
    dv.setInt16(i * 2, Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), true);
  return makeWav(pcm, 24_000);
};
const inner = (r: TtsResult): TtsProvider => ({ synthesize: async () => r });
const words = [{ word: "hi", start: 0, end: 0.5, charStart: 0, charEnd: 2 }];

describe("Mp3Tts", () => {
  it("re-encodes WAV as a much smaller MP3 of the same length and keeps words and duration", async () => {
    const wav = tone(2);
    const r = await new Mp3Tts(inner({ audio: wav, mime: "audio/wav", durationSec: 2, words })).synthesize("hi");
    expect(r.mime).toBe("audio/mpeg");
    expect(r.durationSec).toBe(2);
    expect(r.words).toEqual(words);
    expect(r.audio.length).toBeLessThan(wav.length / 4);
    expect(Math.abs(mp3Duration(r.audio)! - 2)).toBeLessThan(0.15);
  });

  it("passes other audio through untouched", async () => {
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
    const src: TtsResult = { audio: mp3, mime: "audio/mpeg", durationSec: 1, words };
    expect(await new Mp3Tts(inner(src)).synthesize("hi")).toBe(src);
  });
});
