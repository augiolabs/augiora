import { describe, expect, it } from "vitest";
import { frameAt, type DrawOp } from "../../src/render/frame";
import { MONOGRAM_BOX } from "../../src/render/monogram";
import {
  ATTACK,
  DECAY,
  MIN_GAP,
  assignPieces,
  envelope,
  glowAt,
  onsetTimes,
  onsetsOf,
  syllables,
} from "../../src/render/onsets";
import { CAPTION_BOX } from "../../src/render/captions";
import { H, THEME, W } from "../../src/render/theme";
import { SAFE } from "../../src/scene/validate";
import type { TimedPart } from "../../src/scene/types";

const part = (captions: TimedPart["captions"], n = 1): TimedPart => ({
  n,
  title: "t",
  kind: "main",
  audioUrl: "",
  durationSec: 10,
  captions,
  pauses: [],
  elements: [],
});
const talk = part([
  { text: "You", t0: 0.08, t1: 0.16 },
  { text: "keep", t0: 0.24, t1: 0.48 },
  { text: "meaning", t0: 0.56, t1: 0.8 },
  { text: "Claude", t0: 1.28, t1: 1.6 },
  { text: "slipping.", t0: 2.88, t1: 3.56 },
]);
const yellow = (ops: DrawOp[]) =>
  ops.filter((o) => (o.type === "line" || o.type === "poly") && o.color === THEME.emphasis);

describe("onsets", () => {
  it("counts vowel groups as syllables, at least one", () => {
    expect(syllables("You")).toBe(1);
    expect(syllables("meaning")).toBe(2);
    expect(syllables("slipping.")).toBe(2);
    expect(syllables("42")).toBe(1);
    expect(syllables("?")).toBe(0);
  });

  it("splits each word into syllable onsets and skips ones closer than MIN_GAP", () => {
    const ts = onsetTimes(talk.captions);
    expect(ts[0]).toBeCloseTo(0.08);
    expect(ts).toContain(0.24);
    expect(ts).toContain(0.56);
    expect(ts.some((t) => Math.abs(t - 0.68) < 1e-9)).toBe(true); // second syllable of "meaning"
    expect(ts.some((t) => Math.abs(t - 3.22) < 1e-9)).toBe(true); // second syllable of "slipping"
    for (let i = 1; i < ts.length; i++) expect(ts[i]! - ts[i - 1]!).toBeGreaterThanOrEqual(MIN_GAP - 1e-9);
    // "a b" said within 50 ms: the second onset is dropped.
    expect(
      onsetTimes([
        { text: "a", t0: 1, t1: 1.04 },
        { text: "b", t0: 1.05, t1: 1.1 },
      ]),
    ).toEqual([1]);
  });

  it("never lights one of the last two lit pieces", () => {
    const os = assignPieces(
      Array.from({ length: 500 }, (_, i) => i * 0.2),
      14,
      3,
    );
    for (let i = 2; i < os.length; i++) {
      expect(os[i]!.piece).not.toBe(os[i - 1]!.piece);
      expect(os[i]!.piece).not.toBe(os[i - 2]!.piece);
    }
    expect(new Set(os.map((o) => o.piece)).size).toBe(14);
    for (const o of os) {
      expect(o.amp).toBeGreaterThan(0.6);
      expect(o.amp).toBeLessThan(0.9);
    }
  });

  it("rises over ATTACK and decays exponentially over DECAY", () => {
    expect(envelope(-0.01)).toBe(0);
    expect(envelope(0)).toBe(0);
    expect(envelope(ATTACK / 2)).toBeCloseTo(0.5);
    expect(envelope(ATTACK)).toBeCloseTo(1);
    expect(envelope(ATTACK + DECAY)).toBeCloseTo(Math.exp(-1));
    expect(envelope(ATTACK + 0.5)).toBeLessThan(envelope(ATTACK + 0.1));
  });

  it("is deterministic and computed once per part", () => {
    const a = onsetsOf(talk, 6);
    expect(onsetsOf(talk, 6)).toBe(a);
    const copy = part(talk.captions.map((c) => ({ ...c })));
    expect(onsetsOf(copy, 6)).toEqual(a);
    expect(frameAt(talk, 0.6, 0)).toEqual(frameAt(copy, 0.6, 0));
  });
});

describe("glowing monogram", () => {
  it("lights one facet as a filled yellow crystal right after an onset", () => {
    const g = glowAt(talk, 0.24 + ATTACK, 0, 6);
    expect(g.filter((v) => v > 0.5)).toHaveLength(1);
    const lit = yellow(frameAt(talk, 0.24 + ATTACK, 0));
    const fills = lit.filter((o) => o.type === "poly" && o.opacity >= 0.3); // the previous flash is still fading
    expect(fills).toHaveLength(1);
    expect(fills[0]!.opacity).toBeGreaterThanOrEqual(0.3);
    expect(fills[0]!.opacity).toBeLessThanOrEqual(0.55);
  });

  it("uses the live level for strength when there is one", () => {
    const t = 0.24 + ATTACK;
    expect(Math.max(...glowAt(talk, t, 1, 6))).toBeCloseTo(1);
    expect(Math.max(...glowAt(talk, t, 0, 6))).toBeLessThan(0.9);
  });

  it("rests during a silent gap, after the end and while paused", () => {
    expect(glowAt(talk, 2.2, 0, 6).every((v) => v === 0)).toBe(true); // gap 1.6-2.88
    expect(glowAt(talk, 4.5, 0, 6).every((v) => v === 0)).toBe(true);
    expect(yellow(frameAt(talk, 2.2, 0))).toHaveLength(0);
    expect(yellow(frameAt(talk, 0.24 + ATTACK, 0, false))).toHaveLength(0);
  });

  it("brightens the ink strokes with loudness", () => {
    const ink = (ops: DrawOp[]) => ops.filter((o) => o.type === "line" && o.color === THEME.ink).map((o) => o.opacity);
    const quiet = ink(frameAt(talk, 2.2, 0));
    const loud = ink(frameAt(talk, 2.2, 1));
    expect(quiet).toHaveLength(14);
    expect(loud[0]!).toBeGreaterThan(quiet[0]!);
    expect(ink(frameAt(talk, 0.24 + ATTACK, 0))[0]!).toBeGreaterThan(quiet[0]!);
  });

  it("keeps glow and strokes inside its corner box, clear of the safe area and captions", () => {
    const ops = frameAt(talk, 0.24 + ATTACK, 1);
    for (const o of ops) {
      if (o.type === "poly") {
        for (const [x, y] of o.points) {
          expect(x).toBeGreaterThanOrEqual(MONOGRAM_BOX.x0);
          expect(x).toBeLessThanOrEqual(MONOGRAM_BOX.x1);
          expect(y).toBeGreaterThanOrEqual(MONOGRAM_BOX.y0);
          expect(y).toBeLessThanOrEqual(MONOGRAM_BOX.y1);
        }
        continue;
      }
      if (o.type !== "line") continue;
      const pad = o.width / 2;
      expect(Math.min(o.x1, o.x2) - pad).toBeGreaterThanOrEqual(MONOGRAM_BOX.x0);
      expect(Math.max(o.x1, o.x2) + pad).toBeLessThanOrEqual(MONOGRAM_BOX.x1);
      expect(Math.min(o.y1, o.y2) - pad).toBeGreaterThanOrEqual(MONOGRAM_BOX.y0);
      expect(Math.max(o.y1, o.y2) + pad).toBeLessThanOrEqual(MONOGRAM_BOX.y1);
    }
    expect(MONOGRAM_BOX.y0).toBeGreaterThan(SAFE.y1);
    expect(CAPTION_BOX.x1).toBeLessThan(MONOGRAM_BOX.x0);
    expect(MONOGRAM_BOX.x1).toBeLessThanOrEqual(W);
    expect(MONOGRAM_BOX.y1).toBeLessThanOrEqual(H);
    expect(ops.filter((o) => o.type === "text" && o.y >= MONOGRAM_BOX.y0 && o.x >= MONOGRAM_BOX.x0)).toHaveLength(0);
  });
});
