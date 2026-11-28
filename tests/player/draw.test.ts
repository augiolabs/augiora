import { describe, expect, it } from "vitest";
import { drawFrame } from "../../src/player/draw";
import { THEME, W, H } from "../../src/render/theme";

describe("drawFrame", () => {
  it("fills the board colour over the whole canvas before drawing anything", () => {
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) =>
        typeof t[k] === "undefined" ? (...a: unknown[]) => void calls.push(`${k}(${a.join(",")})`) : t[k],
      set: (t, k: string, v) => {
        t[k] = v;
        if (k === "fillStyle") calls.push(`fillStyle=${v}`);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    drawFrame(ctx, [{ type: "line", x1: 0, y1: 0, x2: 1, y2: 1, color: "#ECEAE3", opacity: 1, width: 2 }]);
    expect(calls.slice(0, 2)).toEqual([`fillStyle=${THEME.bg}`, `fillRect(0,0,${W},${H})`]);
    expect(calls.indexOf("stroke()")).toBeGreaterThan(1);
  });
});
