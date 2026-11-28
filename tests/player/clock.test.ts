import { describe, expect, it } from "vitest";
import { PauseClock } from "../../src/player/clock";

describe("PauseClock", () => {
  const FRAME = 1 / 60;

  it("stops at a pause within one frame and reports the pause time", () => {
    const c = new PauseClock([5], 30);
    let stop: ReturnType<PauseClock["tick"]> | null = null;
    let t = 0;
    for (; t < 10 && !stop; t += FRAME) {
      const r = c.tick(t);
      if (r.stop) stop = r;
    }
    expect(stop?.stop).toBe("pause");
    expect(stop?.t).toBe(5);
    expect(t - 5).toBeLessThan(2 * FRAME);
  });

  it("stops only once per pause, so playback can resume past it", () => {
    const c = new PauseClock([5], 30);
    expect(c.tick(5.01).stop).toBe("pause");
    expect(c.tick(5.01).stop).toBeNull();
    expect(c.tick(6).stop).toBeNull();
  });

  it("stops at each pause in order", () => {
    const c = new PauseClock([2, 4], 30);
    expect(c.tick(2.005).t).toBe(2);
    expect(c.tick(3).stop).toBeNull();
    expect(c.tick(4.005)).toEqual({ t: 4, stop: "pause" });
  });

  it("reports the end at the duration", () => {
    const c = new PauseClock([], 10);
    expect(c.tick(9.9)).toEqual({ t: 9.9, stop: null });
    expect(c.tick(10)).toEqual({ t: 10, stop: "end" });
  });

  it("re-arms pauses after a seek back", () => {
    const c = new PauseClock([5], 30);
    c.tick(5.01);
    c.reset(0);
    expect(c.tick(5.01).stop).toBe("pause");
  });

  it("does not pause at a pause the part started past", () => {
    const c = new PauseClock([5], 30);
    c.reset(8);
    expect(c.tick(8.1).stop).toBeNull();
  });
});
