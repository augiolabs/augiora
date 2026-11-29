import { afterEach, describe, expect, it } from "vitest";
import { frameAt, setTextMeasurer, type DrawOp } from "../../src/render/frame";
import { MONOGRAM_BOTTOM, MONOGRAM_BOX } from "../../src/render/monogram";
import { paint } from "../../src/render/paint";
import { THEME } from "../../src/render/theme";
import { CODE_LINE_HEIGHT, type TimedElement, type TimedPart } from "../../src/scene/types";

function part(elements: TimedElement[]): TimedPart {
  return {
    n: 1,
    title: "t",
    kind: "main",
    audioUrl: "",
    durationSec: 10,
    captions: [
      { text: "first", t0: 0, t1: 2 },
      { text: "second", t0: 2, t1: 4 },
    ],
    pauses: [],
    elements,
  };
}

const text = (t0: number, t1: number): TimedElement => ({
  type: "text",
  at: "s",
  x: 100,
  y: 400,
  text: "hello",
  size: 40,
  color: "ink",
  t0,
  t1,
});
const arrow: TimedElement = {
  type: "arrow",
  at: "s",
  points: [
    [100, 300],
    [500, 300],
  ],
  color: "link",
  t0: 1,
  t1: 9,
};
const code: TimedElement = {
  type: "code",
  at: "s",
  x: 100,
  y: 600,
  w: 800,
  lines: ["a = 1", "b = 2", "c = 3"],
  t0: 0,
  t1: 9,
  highlight: [{ at: "h", from: 1, to: 1, t0: 3 }],
};

type Line = Extract<DrawOp, { type: "line" }>;
type Txt = Extract<DrawOp, { type: "text" }>;
const lines = (ops: DrawOp[]) => ops.filter((o): o is Line => o.type === "line");
const texts = (ops: DrawOp[]) => ops.filter((o): o is Txt => o.type === "text");
const content = (ops: DrawOp[]) => texts(ops).filter((o) => o.y >= 180 && o.y < 1600);

describe("frameAt", () => {
  it("draws nothing for an element before t0", () => {
    expect(content(frameAt(part([text(2, 6)]), 1.99, 0))).toHaveLength(0);
  });

  it("fades in over 0.28 s and fades out to 0 at t1", () => {
    const p = part([text(2, 6)]);
    const op = (t: number) => content(frameAt(p, t, 0))[0]?.opacity;
    expect(op(2.14)).toBeCloseTo(0.5, 2);
    expect(op(2.28)).toBe(1);
    expect(op(4)).toBe(1);
    expect(op(5.86)).toBeCloseTo(0.5, 2);
    expect(content(frameAt(p, 6, 0))).toHaveLength(0);
  });

  it("grows an arrow over its first 0.45 s", () => {
    const p = part([arrow]);
    const len = (t: number) =>
      lines(frameAt(p, t, 0))
        .filter((o) => o.y1 === 300 && o.y2 === 300 && o.x1 >= 100 && o.x1 < 600)
        .reduce((m, o) => Math.max(m, o.x2), 0);
    expect(len(1.1)).toBeLessThan(len(1.3));
    expect(len(1.3)).toBeLessThan(len(1.45));
    expect(len(1.45)).toBeCloseTo(500, 6);
    expect(len(1.6)).toBeCloseTo(500, 6);
  });

  it("shows a code highlight only from its time, as a band over its lines, and dims the others", () => {
    const p = part([code]);
    const bands = (t: number) =>
      frameAt(p, t, 0).filter(
        (o): o is Extract<DrawOp, { type: "poly" }> =>
          o.type === "poly" && o.color === THEME.emphasis && o.points[0]![1] < MONOGRAM_BOX.y0,
      );
    expect(bands(2.9)).toHaveLength(0);
    const after = bands(3.5);
    expect(after.length).toBeGreaterThan(0);
    // the band covers exactly the highlighted line (index 1) of the code block
    const lineTop = 600 + CODE_LINE_HEIGHT;
    for (const b of after) {
      const ys = b.points.map((q) => q[1]);
      expect(Math.min(...ys)).toBe(lineTop);
      expect(Math.max(...ys)).toBe(lineTop + CODE_LINE_HEIGHT);
    }
    const mono = texts(frameAt(p, 3.5, 0)).filter((o) => o.font.includes("IBM Plex Mono"));
    expect(mono.some((o) => o.opacity < 0.5)).toBe(true);
  });

  it("uses code lines in mono at CODE_LINE_HEIGHT spacing", () => {
    const lines = texts(frameAt(part([code]), 1, 0)).filter((o) => o.font.includes("IBM Plex Mono"));
    expect(lines.map((o) => o.text)).toEqual(["a = 1", "b = 2", "c = 3"]);
    expect(lines[1]!.y - lines[0]!.y).toBe(CODE_LINE_HEIGHT);
  });

  it("shows the caption phrase in the bottom band, the spoken word in yellow", () => {
    const cap = (t: number) => texts(frameAt(part([]), t, 0)).filter((o) => o.y === MONOGRAM_BOTTOM);
    expect(
      cap(1)
        .map((o) => o.text)
        .join(" "),
    ).toBe("first second");
    expect(cap(1).map((o) => o.color)).toEqual([THEME.emphasis, THEME.ink]);
    expect(cap(3).map((o) => o.color)).toEqual([THEME.ink, THEME.emphasis]);
    expect(cap(3)[0]!.font).toContain("STIX Two Text");
    expect(cap(5)).toHaveLength(0);
  });

  it("uses only theme colours", () => {
    const ops = frameAt(
      part([
        text(0, 9),
        arrow,
        code,
        {
          type: "box",
          at: "s",
          x: 100,
          y: 800,
          w: 400,
          h: 200,
          title: "Box",
          sub: "sub",
          color: "emphasis",
          t0: 0,
          t1: 9,
        },
        { type: "pill", at: "s", x: 600, y: 800, text: "pill", color: "muted", t0: 0, t1: 9 },
      ]),
      4,
      0.5,
    );
    const allowed = new Set<string>(Object.values(THEME).filter((v) => v.startsWith("#")));
    expect(ops.length).toBeGreaterThan(10);
    for (const o of ops) expect(allowed.has(o.color)).toBe(true);
    expect(allowed.size).toBe(6);
  });

  it("keeps ops finite", () => {
    for (const o of frameAt(part([text(0, 9)]), 4, 1)) expect(Number.isFinite(o.opacity)).toBe(true);
  });
});

describe("real text measurement", () => {
  afterEach(() => setTextMeasurer(null));
  const long: TimedElement = {
    type: "text",
    at: "s",
    x: 60,
    y: 400,
    text: "one two three four five six",
    size: 40,
    color: "ink",
    maxWidth: 400,
    t0: 0,
    t1: 9,
  };
  const pill: TimedElement = {
    type: "pill",
    at: "s",
    x: 60,
    y: 800,
    text: "never sudo",
    color: "emphasis",
    t0: 0,
    t1: 9,
  };
  const rects = (ops: DrawOp[]) => ops.filter((o): o is Extract<DrawOp, { type: "rect" }> => o.type === "rect");

  it("wraps with the injected measurer instead of the 0.5em estimate", () => {
    const n = (t: number) => content(frameAt(part([long]), t, 0)).length;
    const estimate = n(1);
    setTextMeasurer((s) => s.length * 40); // very wide glyphs
    expect(n(1)).toBeGreaterThan(estimate);
    setTextMeasurer((s) => s.length * 4); // very narrow glyphs
    expect(n(1)).toBe(1);
  });

  it("sizes pills from the measured text plus padding", () => {
    setTextMeasurer((s) => s.length * 20);
    expect(rects(frameAt(part([pill]), 1, 0))[0]!.w).toBe("never sudo".length * 20 + 56);
  });
});

describe("phone readability", () => {
  const sizeOf = (o: Txt) => Number(/(\d+(?:\.\d+)?)px/.exec(o.font)![1]);
  it("draws box titles, subs, pills, arrow labels and code at 36 px or more", () => {
    const els: TimedElement[] = [
      { type: "box", at: "s", x: 100, y: 800, w: 400, h: 200, title: "Box", sub: "sub", color: "ink", t0: 0, t1: 9 },
      { type: "pill", at: "s", x: 600, y: 800, text: "pill", color: "muted", t0: 0, t1: 9 },
      {
        type: "arrow",
        at: "s",
        points: [
          [100, 300],
          [500, 300],
        ],
        color: "link",
        label: "ask",
        t0: 0,
        t1: 9,
      },
      code,
    ];
    const ts = texts(frameAt(part(els), 5, 0)).filter((o) => o.y < 1600);
    expect(ts.length).toBeGreaterThanOrEqual(5);
    for (const o of ts) expect(sizeOf(o)).toBeGreaterThanOrEqual(36);
  });
  it("fits 40 mono characters in 960 px at the code size", () => {
    const o = texts(frameAt(part([code]), 5, 0)).find((x) => x.font.includes("Plex"))!;
    expect(40 * sizeOf(o) * 0.6).toBeLessThanOrEqual(960);
  });
});

describe("check mark", () => {
  const tick: TimedElement = {
    type: "text",
    at: "s",
    x: 60,
    y: 440,
    text: "✓",
    size: 56,
    color: "emphasis",
    t0: 0,
    t1: 9,
  };

  it("is drawn as chalk strokes in the element colour, not as a font glyph", () => {
    const ops = frameAt(part([tick]), 4, 0);
    expect(texts(ops).filter((o) => o.text === "✓")).toHaveLength(0);
    const strokes = lines(ops).filter((o) => o.color === THEME.emphasis);
    expect(strokes).toHaveLength(2);
    for (const o of strokes) {
      for (const [x, y] of [
        [o.x1, o.y1],
        [o.x2, o.y2],
      ] as const) {
        expect(x).toBeGreaterThanOrEqual(60);
        expect(x).toBeLessThanOrEqual(60 + 56);
        expect(y).toBeGreaterThan(440 - 56);
        expect(y).toBeLessThanOrEqual(440);
      }
    }
  });
});

describe("monogram", () => {
  const mono = (level: number) =>
    lines(frameAt(part([]), 6, level)).filter((o) => o.y1 >= MONOGRAM_BOX.y0 && o.y2 >= MONOGRAM_BOX.y0);

  it("draws exactly 14 line pieces and no text in the bottom-right corner", () => {
    const ops = frameAt(part([]), 6, 0);
    expect(lines(ops)).toHaveLength(14);
    expect(texts(ops).filter((o) => o.y >= MONOGRAM_BOX.y0)).toHaveLength(0);
    expect(mono(0)).toHaveLength(14);
  });

  it("moves further at level 1 than at level 0", () => {
    const a = mono(0),
      b = mono(1),
      c = mono(0);
    expect(c).toEqual(a);
    const d = (x: typeof a, y: typeof a) =>
      x.reduce((s, o, i) => {
        const p = y[i]!;
        return s + Math.abs(o.x1 - p.x1) + Math.abs(o.y1 - p.y1);
      }, 0);
    expect(d(b, a)).toBeGreaterThan(0);
    for (const o of b) {
      expect(Math.min(o.x1, o.x2)).toBeGreaterThanOrEqual(MONOGRAM_BOX.x0);
      expect(Math.max(o.x1, o.x2)).toBeLessThanOrEqual(MONOGRAM_BOX.x1);
      expect(Math.max(o.y1, o.y2)).toBeLessThanOrEqual(MONOGRAM_BOX.y1);
    }
  });
});

describe("paint", () => {
  it("maps ops to canvas calls", () => {
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => void calls.push(`${k}(${a.join(",")})`)),
      set: (t, k: string, v) => {
        t[k] = v;
        calls.push(`${k}=${v}`);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    paint(ctx, [
      { type: "line", x1: 1, y1: 2, x2: 3, y2: 4, color: "#ECEAE3", opacity: 0.5, width: 2 },
      { type: "rect", x: 5, y: 6, w: 7, h: 8, color: "#8F8E88", opacity: 1, width: 1 },
      { type: "text", x: 9, y: 10, text: "hi", font: "40px serif", color: "#E8CB6A", opacity: 1, align: "center" },
    ]);
    expect(calls).toContain("moveTo(1,2)");
    expect(calls).toContain("lineTo(3,4)");
    expect(calls).toContain("stroke()");
    expect(calls).toContain("globalAlpha=0.5");
    expect(calls).toContain("strokeStyle=#ECEAE3");
    expect(calls).toContain("strokeRect(5,6,7,8)");
    expect(calls).toContain("fillText(hi,9,10)");
    expect(calls).toContain("textAlign=center");
    expect(calls).toContain("fillStyle=#E8CB6A");
  });
});

describe("board polish", () => {
  it("holds an element that lasts to the end of the part at full strength (a closing pause stays readable)", () => {
    const p = {
      ...part([{ type: "text", at: "a", x: 60, y: 300, text: "Why?", size: 60, color: "ink", t0: 1, t1: 10 } as never]),
      durationSec: 10,
    };
    const at = (t: number) => texts(frameAt(p, t, 0)).find((o) => o.text === "Why?");
    expect(at(9.95)!.opacity).toBe(1);
    expect(at(10)!.opacity).toBe(1);
  });

  it("sets an arrow's label beside a vertical line, not on it", () => {
    const p = part([
      {
        type: "arrow",
        at: "a",
        points: [
          [300, 300],
          [300, 700],
        ],
        color: "ink",
        label: "sends",
        t0: 0,
        t1: 9,
      } as never,
    ]);
    const label = texts(frameAt(p, 5, 0)).find((o) => o.text === "sends")!;
    expect(label.x).toBeGreaterThan(300);
    expect(label.align).toBe("left");
  });
});
