import { describe, expect, it } from "vitest";
import {
  CAPTION_BOX,
  MAX_CHARS,
  MIN_SHOW,
  captionAt,
  captionOps,
  phrasesOf,
  type Word,
} from "../../src/render/captions";
import { MONOGRAM_BOX } from "../../src/render/monogram";
import { THEME } from "../../src/render/theme";
import type { TimedPart } from "../../src/scene/types";

/** Words spoken back to back, 0.25 s each with 0.05 s between. */
const say = (text: string, from = 0): Word[] =>
  text.split(" ").map((w, i) => ({ text: w, t0: from + i * 0.3, t1: from + i * 0.3 + 0.25 }));
const texts = (ws: Word[][]) => ws.map((g) => g.map((w) => w.text).join(" "));
const part = (captions: Word[], pauses: number[] = []): TimedPart => ({
  n: 1,
  title: "t",
  kind: "main",
  audioUrl: "",
  durationSec: 30,
  captions,
  pauses,
  elements: [],
});

describe("phrasesOf", () => {
  it("groups 2-5 words and breaks at sentence ends and commas", () => {
    const ps = phrasesOf(say("You keep meaning to try Claude Code, and it keeps slipping. So today we fix that"));
    expect(texts(ps.map((p) => p.words))).toEqual([
      "You keep meaning to try",
      "Claude Code,",
      "and it keeps slipping.",
      "So today we fix that",
    ]);
    for (const p of ps) expect(p.words.length).toBeLessThanOrEqual(5);
  });

  it("joins punctuation-only tokens to the word before", () => {
    const ws = [
      { text: "sudo", t0: 0, t1: 0.5 },
      { text: "?", t0: 0.3, t1: 0.5 },
      { text: "Because", t0: 0.6, t1: 1 },
    ];
    expect(texts(phrasesOf(ws).map((p) => p.words))).toEqual(["sudo?", "Because"]);
  });

  it("never spans a narration pause or a long silence", () => {
    const ws = [...say("one two three"), ...say("four five", 0.9), ...say("six seven", 3)];
    const ps = phrasesOf(ws, [0.9]);
    expect(texts(ps.map((p) => p.words))).toEqual(["one two three", "four five", "six seven"]);
  });

  it("keeps lines to MAX_CHARS and at most two lines", () => {
    const ps = phrasesOf(say("internationalization considerations notwithstanding everything documented"));
    for (const p of ps) {
      expect(p.lines.length).toBeLessThanOrEqual(2);
      for (const l of p.lines)
        if (l.length > 1) expect(l.map((w) => w.text).join(" ").length).toBeLessThanOrEqual(MAX_CHARS);
    }
    expect(ps.length).toBeGreaterThan(1);
    const [b] = phrasesOf(say("Because it creates more problems"));
    expect(texts(b!.lines)).toEqual(["Because it creates", "more problems"]); // balanced, no orphan
  });

  it("holds a phrase at least MIN_SHOW unless the next starts sooner, and bridges short gaps", () => {
    const [a, b] = phrasesOf([
      { text: "Hi.", t0: 1, t1: 1.1 },
      { text: "Yes", t0: 3, t1: 3.2 },
    ]);
    expect(a!.until).toBeCloseTo(1 + MIN_SHOW);
    expect(b!.until).toBeCloseTo(3 + MIN_SHOW);
    const [c] = phrasesOf([
      { text: "Hi.", t0: 1, t1: 1.1 },
      { text: "Yes", t0: 1.3, t1: 1.5 },
    ]);
    expect(c!.until).toBeCloseTo(1.3);
  });
});

describe("captionAt / captionOps", () => {
  const p = part(say("Install it in five minutes. Then ask"));
  const measure = (s: string, font: string) => s.length * Number(/(\d+)px/.exec(font)![1]) * 0.5;

  it("highlights the word being spoken", () => {
    expect(captionAt(p, 0.35)!.active).toBe(1);
    const ops = captionOps(p, 0.35, measure);
    expect(ops.map((o) => (o.type === "text" ? o.text : ""))).toEqual(["Install", "it", "in", "five", "minutes."]);
    expect(ops.filter((o) => o.color === THEME.emphasis)).toHaveLength(1);
    expect(captionAt(p, 20)).toBeNull();
  });

  it("stays left of the monogram", () => {
    for (const o of captionOps(p, 0.35, measure)) {
      if (o.type !== "text") continue;
      expect(o.x).toBeGreaterThanOrEqual(CAPTION_BOX.x0);
      expect(o.x + measure(o.text, o.font)).toBeLessThanOrEqual(CAPTION_BOX.x1 + 1);
      expect(o.x + measure(o.text, o.font)).toBeLessThan(MONOGRAM_BOX.x0);
    }
  });
});
