import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AlignedTts } from "../../src/tts/aligned";
import { TtsTimingError, type Aligner, type AsrWord, type RawSpeech, type SpeechSynth } from "../../src/tts/types";
import { makeWav, parseWav } from "../../src/tts/wav";

type Fixture = { language: string; text: string; durationSec: number; asr: AsrWord[] };
const hu = JSON.parse(readFileSync("tests/tts/fixtures/align-hu.json", "utf8")) as Fixture;

const wavSpeech = (sec: number): RawSpeech => ({
  audio: makeWav(new Uint8Array(24_000 * 2 * Math.ceil(sec)), 24_000),
  mime: "audio/wav",
  durationSec: sec,
});
const synthOf = (speech: RawSpeech, identity = "synth-x"): SpeechSynth => ({
  identity,
  synthesize: async () => speech,
});
const alignerOf = (
  asr: AsrWord[],
  seen: { mime?: string; language?: string; rate?: number }[] = [],
  identity = "aligner-y",
): Aligner => ({
  identity,
  async transcribeWords(audio, mime, language) {
    seen.push({ mime, language, rate: mime === "audio/wav" ? parseWav(audio).sampleRate : undefined });
    return asr;
  },
});

describe("AlignedTts", () => {
  it("times the Hungarian script with the recognised words, keeping the audio and the char offsets", async () => {
    const speech = wavSpeech(hu.durationSec);
    const tts = new AlignedTts(synthOf(speech), alignerOf(hu.asr), "hu");
    const r = await tts.synthesize(hu.text);
    expect(r.audio).toBe(speech.audio);
    expect(r.mime).toBe("audio/wav");
    expect(r.words).toHaveLength(37);
    for (const w of r.words) expect(hu.text.slice(w.charStart, w.charEnd)).toBe(w.word);
    expect(r.words[0]).toMatchObject({ word: "A", start: 0, end: 0.36 });
  });

  it("sends the aligner 16 kHz audio and the language, not the 24 kHz original", async () => {
    const seen: { mime?: string; language?: string; rate?: number }[] = [];
    await new AlignedTts(synthOf(wavSpeech(hu.durationSec)), alignerOf(hu.asr, seen), "hu").synthesize(hu.text);
    expect(seen).toEqual([{ mime: "audio/wav", language: "hu", rate: 16_000 }]);
  });

  it("passes non-WAV audio through untouched", async () => {
    const audio = new Uint8Array([1, 2, 3, 4]);
    let got: Uint8Array | undefined;
    const aligner: Aligner = { identity: "a", transcribeWords: async (a) => ((got = a), hu.asr) };
    await new AlignedTts(synthOf({ audio, mime: "audio/mpeg", durationSec: hu.durationSec }), aligner, "hu").synthesize(
      hu.text,
    );
    expect(got).toBe(audio);
  });

  it("never reports a duration shorter than the last word", async () => {
    const r = await new AlignedTts(synthOf(wavSpeech(5)), alignerOf(hu.asr), "hu").synthesize(hu.text);
    expect(r.durationSec).toBeCloseTo(hu.asr.at(-1)!.end, 5);
  });

  it("throws TtsTimingError when too little of the script is recognised", async () => {
    const tts = new AlignedTts(synthOf(wavSpeech(3)), alignerOf([{ word: "unrelated", start: 0, end: 1 }]), "hu");
    await expect(tts.synthesize(hu.text)).rejects.toBeInstanceOf(TtsTimingError);
  });

  it("has an identity made of the voice, the aligner and the language, for cache keys", () => {
    const tts = new AlignedTts(synthOf(wavSpeech(1), 'gemini:m:Sulafat:""'), alignerOf([], [], "whisper@cf"), "hu");
    expect(tts.identity).toBe('gemini:m:Sulafat:""|whisper@cf|hu');
  });
});
