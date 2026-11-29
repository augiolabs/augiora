import { describe, expect, it } from "vitest";
import { DIAGRAM_BOX, layoutDiagram, labelWidth } from "../../src/scene/diagram";

const chain = {
  nodes: [
    { id: "player", label: "Player" },
    { id: "worker", label: "Worker" },
    { id: "d1", label: "D1" },
    { id: "r2", label: "R2" },
  ],
  edges: [
    { from: "player", to: "worker" },
    { from: "worker", to: "d1" },
    { from: "worker", to: "r2" },
  ],
};

const inside = (b: { x: number; y: number; w: number; h: number }) =>
  b.x >= DIAGRAM_BOX.x &&
  b.y >= DIAGRAM_BOX.y &&
  b.x + b.w <= DIAGRAM_BOX.x + DIAGRAM_BOX.w &&
  b.y + b.h <= DIAGRAM_BOX.y + DIAGRAM_BOX.h;

describe("layoutDiagram", () => {
  it("puts each node one layer below its parents, side by side within a layer, inside the box", () => {
    const l = layoutDiagram(chain);
    const by = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
    expect(by.player!.y).toBeLessThan(by.worker!.y);
    expect(by.worker!.y).toBeLessThan(by.d1!.y);
    expect(by.d1!.y).toBe(by.r2!.y);
    expect(by.d1!.x).toBeLessThan(by.r2!.x);
    for (const n of l.nodes) expect(inside(n)).toBe(true);
  });

  it("uses the whole height for the layers it has", () => {
    const l = layoutDiagram(chain);
    const bottom = Math.max(...l.nodes.map((n) => n.y + n.h));
    expect(bottom).toBeGreaterThan(DIAGRAM_BOX.y + DIAGRAM_BOX.h * 0.8);
  });

  it("draws an edge from the bottom of its source to the top of its target", () => {
    const l = layoutDiagram(chain);
    const by = Object.fromEntries(l.nodes.map((n) => [n.id, n]));
    const e = l.edges.find((x) => x.from === "player")!;
    expect(e.points[0]).toEqual([by.player!.x + by.player!.w / 2, by.player!.y + by.player!.h]);
    expect(e.points.at(-1)).toEqual([by.worker!.x + by.worker!.w / 2, by.worker!.y]);
  });

  it("survives a cycle: the edge back up is routed beside the nodes", () => {
    const l = layoutDiagram({
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    });
    const back = l.edges.find((e) => e.from === "b")!;
    expect(back.points.length).toBeGreaterThan(2);
    const [a, b] = l.nodes;
    expect(a!.y).toBeLessThan(b!.y);
  });

  it("lays out in a region of its own when one is given", () => {
    const l = layoutDiagram({ ...chain, x: 100, y: 600, w: 800, h: 600 });
    for (const n of l.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(100);
      expect(n.y + n.h).toBeLessThanOrEqual(1200);
    }
  });
});

describe("labelWidth", () => {
  it("estimates the small-caps label's width, so the validator can say when a label does not fit", () => {
    expect(labelWidth("Worker")).toBeGreaterThan(labelWidth("D1"));
  });
});

describe("a diagram in a part", () => {
  const part = (diagram: Record<string, unknown>) => ({
    title: "t",
    narration: "[a] One [b] two [c] three.",
    scenes: [{ at: "a", elements: [{ type: "diagram", at: "a", ...diagram }] }],
  });
  const nodes = [
    { id: "a", label: "Player" },
    { id: "b", label: "Worker", at: "b" },
  ];

  it("validates, and counts its nodes and arrows as elements", async () => {
    const { validatePart, MAX_ELEMENTS } = await import("../../src/scene/validate");
    expect(validatePart(part({ nodes, edges: [{ from: "a", to: "b", at: "c" }] })).ok).toBe(true);
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: "N" }));
    const big = { ...part({ nodes: many, edges: [] }) };
    big.scenes[0]!.elements.push(
      ...Array.from({ length: MAX_ELEMENTS - 11 }, () => ({
        type: "text",
        at: "a",
        x: 60,
        y: 100,
        text: "x",
        size: 40,
        color: "ink",
      })),
    );
    const v = validatePart(big);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.join()).toMatch(/elements in the part, at most 40/);
  });

  it("names a missing node, a reused id, an unknown marker and a label that does not fit its node", async () => {
    const { validatePart } = await import("../../src/scene/validate");
    const v = validatePart(
      part({
        nodes: [
          { id: "a", label: "Player", at: "zz" },
          { id: "a", label: "x" },
          { id: "c", label: "A label far too long to fit" },
          { id: "d", label: "D" },
          { id: "e", label: "E" },
        ],
        edges: [{ from: "a", to: "nope" }],
      }),
    );
    if (v.ok) throw new Error("should fail");
    expect(v.errors.join("\n")).toMatch(/nodes\[0\]\.at: marker "zz" is not defined/);
    expect(v.errors.join("\n")).toMatch(/nodes\[1\]\.id: "a" is used twice/);
    expect(v.errors.join("\n")).toMatch(/edges\[0\]\.to: no node "nope"/);
  });

  it("refuses a label wider than the node the layout gives it", async () => {
    const { validatePart } = await import("../../src/scene/validate");
    const v = validatePart(
      part({
        nodes: [
          { id: "a", label: "A label far too long" },
          { id: "b", label: "B" },
          { id: "c", label: "C" },
        ],
        edges: [],
      }),
    );
    if (v.ok) throw new Error("should fail");
    expect(v.errors[0]).toMatch(/nodes\[0\]\.label: about \d+ px wide, but its node is \d+ px/);
  });

  it("compiles each node at its own marker and each arrow once both of its nodes show", async () => {
    const { compilePart } = await import("../../src/scene/compile");
    const { FakeTts } = await import("../../src/tts/fake");
    const { timed } = await compilePart(
      { ...part({ nodes, edges: [{ from: "a", to: "b" }] }) } as never,
      new FakeTts(),
      1,
      "",
    );
    const d = timed.elements[0] as Extract<(typeof timed.elements)[number], { type: "diagram" }>;
    const [a, b] = d.nodes;
    expect(b!.t0).toBeGreaterThan(a!.t0);
    expect(d.edges[0]!.t0).toBe(b!.t0);
    expect(d.edges[0]!.points[0]).toEqual([a!.x + a!.w / 2, a!.y + a!.h]);
  });
});

describe("code panel fields", () => {
  it("accepts a file, a first line number and a language, and needs room for the header", async () => {
    const { validatePart } = await import("../../src/scene/validate");
    const code = (extra: Record<string, unknown>) => ({
      title: "t",
      narration: "[a] Code.",
      scenes: [
        { at: "a", elements: [{ type: "code", at: "a", x: 60, y: 300, w: 900, lines: ["const a = 1;"], ...extra }] },
      ],
    });
    expect(validatePart(code({ file: "src/agent/loop.ts", start: 84, lang: "ts" })).ok).toBe(true);
    const bad = validatePart(code({ file: "x.ts", y: 80, start: 1.5, lang: "cobol" }));
    if (bad.ok) throw new Error("should fail");
    expect(bad.errors.join("\n")).toMatch(/file header needs 56 px/);
    expect(bad.errors.join("\n")).toMatch(/start: must be a whole line number/);
    expect(bad.errors.join("\n")).toMatch(/lang: must be one of ts, js, json/);
  });
});
