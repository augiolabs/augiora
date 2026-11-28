import { describe, expect, it } from "vitest";
import { mergeFeed, pickRecorderType, safeHttpUrl } from "../../src/player/feed";
import type { TimedPart } from "../../src/scene/types";

const part = (n: number, title = `p${n}`): TimedPart => ({
  n,
  title,
  kind: "main",
  audioUrl: `/feed/part-${n}.wav`,
  durationSec: 5,
  captions: [],
  pauses: [],
  elements: [],
});

describe("mergeFeed", () => {
  it("adds only parts with higher numbers and keeps earlier objects identical", () => {
    const cur = [part(1), part(2)];
    const out = mergeFeed(cur, [part(1), part(2), part(3), part(4)]);
    expect(out.map((p) => p.n)).toEqual([1, 2, 3, 4]);
    expect(out[0]).toBe(cur[0]);
    expect(out[1]).toBe(cur[1]);
  });

  it("ignores a changed copy of an existing part", () => {
    const cur = [part(1), part(2)];
    const out = mergeFeed(cur, [part(1, "changed"), part(2, "changed"), part(3)]);
    expect(out[0]?.title).toBe("p1");
    expect(out[1]?.title).toBe("p2");
    expect(out).toHaveLength(3);
  });

  it("ignores lower numbers and returns the same array when nothing is new", () => {
    const cur = [part(1), part(2)];
    expect(mergeFeed(cur, [part(1)])).toBe(cur);
  });

  it("orders incoming parts by number", () => {
    expect(mergeFeed([], [part(2), part(1)]).map((p) => p.n)).toEqual([1, 2]);
  });
});

describe("pickRecorderType", () => {
  it("returns audio/mp4 when only that passes", () => {
    expect(pickRecorderType((t) => t === "audio/mp4")).toBe("audio/mp4");
  });
  it("prefers audio/mp4 over webm", () => {
    expect(pickRecorderType(() => true)).toBe("audio/mp4");
  });
  it("falls back to webm opus", () => {
    expect(pickRecorderType((t) => t === "audio/webm;codecs=opus")).toBe("audio/webm;codecs=opus");
  });
  it("returns null when none pass", () => {
    expect(pickRecorderType(() => false)).toBeNull();
  });
});

describe("safeHttpUrl", () => {
  it("accepts http and https only", () => {
    expect(safeHttpUrl("https://docs.npmjs.com/")).toBe("https://docs.npmjs.com/");
    expect(safeHttpUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl(" JavaScript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<b>x</b>")).toBeNull();
    expect(safeHttpUrl("/relative")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
  });
});
