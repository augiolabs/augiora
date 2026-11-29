import { describe, expect, it } from "vitest";
import { CHARS_PER_SEC, FAKE_CHARS_PER_SEC, FakeTts, charsPerSecError, speakingRate } from "../../src/tts/fake";

describe("FakeTts", () => {
  it("speaks the default 15.5 characters per second when no pace is given", async () => {
    const text = "The river is wide.";
    const r = await new FakeTts().synthesize(text);
    expect(r.durationSec).toBeCloseTo(text.length / FAKE_CHARS_PER_SEC, 8);
    expect(r.words[0]).toMatchObject({ word: "The", start: 0, charStart: 0 });
    expect(r.words[1]!.start).toBeCloseTo(4 / FAKE_CHARS_PER_SEC, 8);
    expect(r.mime).toBe("audio/wav");
    expect(r.audio.byteLength).toBeGreaterThan(44);
  });

  it("scales every word and the duration by the given pace", async () => {
    const text = "The river is wide.";
    const slow = await new FakeTts(10).synthesize(text);
    const fast = await new FakeTts(20).synthesize(text);
    expect(slow.durationSec).toBeCloseTo(text.length / 10, 8);
    expect(fast.durationSec).toBeCloseTo(text.length / 20, 8);
    expect(slow.durationSec).toBeCloseTo(fast.durationSec * 2, 8);
    expect(slow.words.map((w) => w.word)).toEqual(fast.words.map((w) => w.word));
    expect(slow.words[2]!.start).toBeCloseTo(fast.words[2]!.start * 2, 8);
  });

  it("rejects a pace that cannot time speech", () => {
    expect(() => new FakeTts(0)).toThrow(/above 0/);
    expect(() => new FakeTts(Number.NaN)).toThrow(/above 0/);
    expect(() => new FakeTts(-3)).toThrow(/above 0/);
  });
});

describe("speaking rate", () => {
  it("uses 15.5 when an augio sets no pace", () => {
    expect(speakingRate(undefined)).toBe(FAKE_CHARS_PER_SEC);
    expect(speakingRate(12)).toBe(12);
  });

  it("accepts 8 to 25 and refuses anything else", () => {
    expect(CHARS_PER_SEC).toEqual({ min: 8, max: 25 });
    expect(charsPerSecError(undefined)).toBeNull();
    expect(charsPerSecError(8)).toBeNull();
    expect(charsPerSecError(15.5)).toBeNull();
    expect(charsPerSecError(25)).toBeNull();
    for (const v of [7.9, 25.1, 0, 120, "15.5", null]) expect(charsPerSecError(v)).toMatch(/8 to 25/);
  });
});
