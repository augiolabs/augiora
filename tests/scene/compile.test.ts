import { describe, expect, it } from "vitest";
import { compilePart } from "../../src/scene/compile";
import { parseNarration } from "../../src/scene/narration";
import { FakeTts } from "../../src/tts/fake";
import { TtsTimingError, type TtsProvider } from "../../src/tts/types";
import type { AuthoredPart } from "../../src/scene/types";

const CPS = 15.5;

describe("parseNarration", () => {
  it("splits caption from speech", () => {
    const p = parseNarration("Hit {nginx|engine x} now");
    expect(p.spoken).toBe("Hit engine x now");
    expect(p.captionWords.map((w) => w.caption)).toEqual(["Hit", "nginx", "now"]);
    const w = p.captionWords[1]!;
    expect(p.spoken.slice(w.spokenStart, w.spokenEnd)).toBe("engine x");
  });

  it("puts a marker at the start of the following word", () => {
    const p = parseNarration("one [a] two three [b]four");
    expect(p.spoken).toBe("one two three four");
    expect(p.markers.a).toBe(p.spoken.indexOf("two"));
    expect(p.markers.b).toBe(p.spoken.indexOf("four"));
  });

  it("collects pause markers", () => {
    const p = parseNarration("one [pause] two [pause2] three");
    expect(p.pauses).toEqual([p.spoken.indexOf("two"), p.spoken.indexOf("three")]);
  });
});

const part = (over: Partial<AuthoredPart> = {}): AuthoredPart => ({
  title: "T",
  narration: "alpha beta [one] gamma delta [two] epsilon zeta",
  scenes: [{ at: "one", elements: [] }],
  ...over,
});

describe("compilePart", () => {
  it("resolves marker times from word timings", async () => {
    const p = part({
      narration: "alpha beta [one] gamma delta [two] epsilon zeta",
      scenes: [
        { at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "a", color: "ink", at: "s" }] },
        { at: "two", elements: [{ type: "pill", x: 100, y: 200, text: "b", color: "ink", at: "s", until: "end" }] },
      ],
    });
    const { timed, audio } = await compilePart(p, new FakeTts(), 3, "/a/3.wav");
    const spoken = "alpha beta gamma delta epsilon zeta";
    expect(timed.n).toBe(3);
    expect(timed.kind).toBe("main");
    expect(timed.audioUrl).toBe("/a/3.wav");
    expect(audio.length).toBeGreaterThan(0);
    expect(timed.durationSec).toBeCloseTo(spoken.length / CPS);
    const e0 = timed.elements[0]!;
    expect(e0.t0).toBeCloseTo(spoken.indexOf("gamma") / CPS);
    // until absent: scene end = next scene's start
    expect(e0.t1).toBeCloseTo(spoken.indexOf("epsilon") / CPS);
    const e1 = timed.elements[1]!;
    expect(e1.t0).toBeCloseTo(spoken.indexOf("epsilon") / CPS);
    expect(e1.t1).toBeCloseTo(timed.durationSec);
  });

  it("emits captions and pauses with times", async () => {
    const p = part({
      narration: "Hit {nginx|engine x} [pause] now [one]ok",
      scenes: [{ at: "one", elements: [] }],
    });
    const { timed } = await compilePart(p, new FakeTts(), 1, "u");
    expect(timed.captions.map((c) => c.text)).toEqual(["Hit", "nginx", "now", "ok"]);
    const spoken = "Hit engine x now ok";
    expect(timed.captions[1]!.t0).toBeCloseTo(spoken.indexOf("engine") / CPS);
    expect(timed.captions[1]!.t1).toBeCloseTo(spoken.indexOf("x now") / CPS + 1 / CPS);
    expect(timed.pauses).toHaveLength(1);
    expect(timed.pauses[0]).toBeCloseTo(spoken.indexOf("now") / CPS);
  });

  it("times code highlights and passes followup through", async () => {
    const followup = { question: "q", research: false, sources: [] };
    const p = part({
      scenes: [
        {
          at: "one",
          elements: [
            {
              type: "code",
              x: 100,
              y: 200,
              w: 500,
              at: "s",
              lines: ["a", "b"],
              highlight: [{ at: "two", from: 0, to: 1 }],
            },
          ],
        },
      ],
      followup,
    });
    const { timed } = await compilePart(p, new FakeTts(), 2, "u");
    const el = timed.elements[0]!;
    expect(el.type).toBe("code");
    if (el.type === "code") {
      expect(el.highlight![0]!.t0).toBeCloseTo("alpha beta gamma delta ".length / CPS);
    }
    expect(timed.followup).toEqual(followup);
    expect(timed.kind).toBe("followup");
  });

  it("clamps an element ending past the audio", async () => {
    const tts: TtsProvider = {
      async synthesize(text) {
        const r = await new FakeTts().synthesize(text);
        return { ...r, durationSec: r.durationSec - 0.5 };
      },
    };
    const p = part({
      scenes: [
        { at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "a", color: "ink", at: "s", until: "end" }] },
      ],
    });
    const { timed } = await compilePart(p, tts, 1, "u");
    expect(timed.elements[0]!.t1).toBe(timed.durationSec);
  });

  it("throws when until resolves before at", async () => {
    const p = part({
      scenes: [
        { at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "a", color: "ink", at: "two", until: "one" }] },
      ],
    });
    await expect(compilePart(p, new FakeTts(), 1, "u")).rejects.toThrow(/until.*before/);
  });

  it("throws when scenes are out of narration order", async () => {
    const p = part({
      scenes: [
        { at: "two", elements: [] },
        { at: "one", elements: [] },
      ],
    });
    await expect(compilePart(p, new FakeTts(), 1, "u")).rejects.toThrow(/narration order/);
  });

  it("throws when an element starts after its scene ends", async () => {
    const p = part({
      narration: "alpha [one] beta [two] gamma [three] delta",
      scenes: [
        { at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "a", color: "ink", at: "three" }] },
        { at: "two", elements: [] },
      ],
    });
    await expect(compilePart(p, new FakeTts(), 1, "u")).rejects.toThrow(/scene end.*before at "three"/);
  });

  it("resolves a marker at the end of the narration to durationSec", async () => {
    const p = part({
      narration: "a b [one]",
      scenes: [{ at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "a", color: "ink", at: "s" }] }],
    });
    const { timed } = await compilePart(p, new FakeTts(), 1, "u");
    expect(timed.elements[0]!.t0).toBe(timed.durationSec);
  });

  it("does not treat inherited object keys as markers", async () => {
    const parsed = parseNarration("a [constructor] b [toString] c");
    expect(parsed.markers.constructor).toBe(2);
    expect(parsed.markers.toString).toBe(4);
    const p = part({ scenes: [{ at: "one", elements: [] }] });
    const q = parseNarration("a b");
    expect(q.markers.constructor).toBeUndefined();
    await expect(
      compilePart({ ...p, scenes: [{ at: "toString", elements: [] }] }, new FakeTts(), 1, "u"),
    ).rejects.toThrow(/not defined/);
  });

  it("throws TtsTimingError when the provider has no word timings", async () => {
    const tts: TtsProvider = {
      async synthesize() {
        return { audio: new Uint8Array(1), mime: "audio/wav", durationSec: 3, words: [] };
      },
    };
    await expect(compilePart(part(), tts, 1, "u")).rejects.toBeInstanceOf(TtsTimingError);
  });
});
