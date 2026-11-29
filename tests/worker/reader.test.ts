import { describe, expect, it } from "vitest";
import type { TimedPart } from "../../src/scene/types";
import { noteFiles, saidAround, threadFiles, threadOf } from "../../worker/reader";

const part = (over: Partial<TimedPart> = {}): TimedPart => ({
  n: 1,
  title: "The front door",
  kind: "main",
  audioUrl: "/a.wav",
  durationSec: 12,
  captions: [
    { text: "A question", t0: 0, t1: 1 },
    { text: "starts as a POST.", t0: 1, t1: 3 },
    { text: "Then the Worker", t0: 8, t1: 9.5 },
    { text: "checks the session.", t0: 9.5, t1: 11 },
  ],
  pauses: [],
  elements: [
    { type: "text", at: "a", x: 60, y: 140, text: "POST /ask", size: 100, color: "ink", t0: 0.4, t1: 12 },
    {
      type: "box",
      at: "b",
      x: 60,
      y: 300,
      w: 400,
      h: 170,
      title: "questions",
      sub: "one row",
      color: "ink",
      t0: 8,
      t1: 12,
    },
    {
      type: "arrow",
      at: "b",
      points: [
        [0, 0],
        [1, 1],
      ],
      color: "muted",
      t0: 8,
      t1: 12,
    },
    { type: "code", at: "c", x: 60, y: 600, w: 900, lines: ["const a = 1;", "return a;"], t0: 9.5, t1: 12 },
  ],
  ...over,
});

describe("threadOf and threadFiles", () => {
  it("joins the captions into narration and lists what appears on screen with its time", () => {
    const [t] = threadOf([part()]);
    expect(t!.narration).toBe("A question starts as a POST. Then the Worker checks the session.");
    expect(t!.screen).toEqual([
      "0.4 s · text: POST /ask",
      "8.0 s · box: questions (one row)",
      "9.5 s · code:\n      const a = 1;\n      return a;",
    ]);
  });

  it("writes one thread/part-N.md per main part", () => {
    const files = threadFiles(threadOf([part(), part({ n: 2, title: "Second" })]));
    expect(files.map((f) => f.path)).toEqual(["thread/part-1.md", "thread/part-2.md"]);
    expect(files[0]!.text).toBe(
      [
        "# Part 1: The front door",
        "",
        "## Narration",
        "",
        "A question starts as a POST. Then the Worker checks the session.",
        "",
        "## On screen (seconds from the start of the part)",
        "",
        "- 0.4 s · text: POST /ask",
        "- 8.0 s · box: questions (one row)",
        "- 9.5 s · code:\n      const a = 1;\n      return a;",
        "",
      ].join("\n"),
    );
  });

  it("puts notes under notes/", () => {
    expect(noteFiles([{ id: "source", text: "post" }])).toEqual([{ path: "notes/source.md", text: "post" }]);
  });
});

describe("saidAround", () => {
  it("returns what was said in the seconds before the pause", () => {
    expect(saidAround(part().captions, 10)).toBe("starts as a POST. Then the Worker checks the session.");
    expect(saidAround(part().captions, 2)).toBe("A question starts as a POST.");
  });

  it("keeps the end when the window holds a lot of text", () => {
    const long = Array.from({ length: 200 }, (_, i) => ({ text: `word${i}`, t0: i * 0.04, t1: i * 0.04 + 0.04 }));
    const s = saidAround(long, 7.9);
    expect(s.length).toBeLessThanOrEqual(400);
    expect(s.endsWith("word197")).toBe(true);
  });
});
