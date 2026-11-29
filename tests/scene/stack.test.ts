import { describe, expect, it } from "vitest";
import { STACK_BOX, layoutStack } from "../../src/scene/stack";
import { validatePart } from "../../src/scene/validate";
import type { StackElement } from "../../src/scene/types";

const stack = (items: StackElement["items"], extra: Partial<StackElement> = {}): StackElement => ({
  type: "stack",
  at: "a",
  items,
  ...extra,
});

const part = (elements: unknown[]) => ({
  title: "t",
  narration: "[a] One [b] two [c] three.",
  scenes: [{ at: "a", elements }],
});

describe("layoutStack", () => {
  it("places the blocks top to bottom, inside the column, without overlap", () => {
    const { elements } = layoutStack(
      stack([
        { kind: "title", text: "The cap, in one line" },
        { kind: "code", file: "src/agent/tools.ts", start: 11, lines: ["export const MAX_MODEL_CALLS = 20;"] },
        { kind: "line", text: "Twenty calls, then it stops." },
        { kind: "pill", text: "20 calls" },
      ]),
    );
    const kinds = elements.map((e) => e.element.type);
    expect(kinds).toEqual(["text", "code", "text", "pill"]);
    const ys = elements.map((e) => (e.element as { y: number }).y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    for (const { element: e } of elements) {
      const { x, y } = e as { x: number; y: number };
      expect(x).toBeGreaterThanOrEqual(STACK_BOX.x);
      expect(y).toBeGreaterThan(STACK_BOX.y);
      expect(y).toBeLessThan(STACK_BOX.y + STACK_BOX.h);
    }
    const code = elements[1]!.element as { x: number; w: number };
    expect(code.x + code.w).toBeLessThanOrEqual(STACK_BOX.x + STACK_BOX.w);
  });

  it("wraps a long line into lines 1.3 sizes apart, each within the column", () => {
    const text = "A run that hits the call cap now ends with its last passing draft instead of a refusal.";
    const { elements } = layoutStack(stack([{ kind: "line", text }]));
    expect(elements.length).toBeGreaterThan(1);
    const lines = elements.map((e) => e.element as { y: number; size: number; text: string });
    expect(lines.map((l) => l.text).join(" ")).toBe(text);
    expect(lines[1]!.y - lines[0]!.y).toBeCloseTo(1.3 * lines[0]!.size);
    for (const l of lines) expect(0.5 * l.size * l.text.length).toBeLessThanOrEqual(STACK_BOX.w);
    // Even lines, not a full line and an orphan.
    const title = layoutStack(stack([{ kind: "title", text: "When the count runs out" }])).elements;
    expect(title.map((e) => (e.element as { text: string }).text)).toEqual(["When the count", "runs out"]);
  });

  it("sits a short stack above the middle of the column, not against its top", () => {
    const { elements, height } = layoutStack(
      stack([
        { kind: "big", text: "20" },
        { kind: "line", text: "model calls" },
      ]),
    );
    const first = elements[0]!.element as { y: number; size: number };
    const top = first.y - 0.8 * first.size;
    expect(top).toBeGreaterThan(STACK_BOX.y + 200);
    expect(top + height / 2).toBeLessThan(STACK_BOX.y + STACK_BOX.h / 2);
  });
});

describe("a stack in a part", () => {
  it("validates, and names the item a problem is in", () => {
    expect(
      validatePart(
        part([
          stack([
            { kind: "title", text: "Hi" },
            { kind: "line", text: "One line", at: "b" },
          ]),
        ]),
      ).ok,
    ).toBe(true);
    const v = validatePart(
      part([
        stack([
          { kind: "heading", text: "x" } as never,
          { kind: "code", lines: ["const tooLong = 'this line is far longer than forty';"] },
          { kind: "line", text: "late", at: "zz" },
        ]),
      ]),
    );
    if (v.ok) throw new Error("should fail");
    const errors = v.errors.join("\n");
    expect(errors).toMatch(/elements\[0\]\.items\[0\]\.kind: must be one of big, title, line, note, pill, code/);
    expect(errors).toMatch(/elements\[0\]\.items\[1\]\.lines\[0\]: \d+ characters, at most 40/);
    expect(errors).toMatch(/elements\[0\]\.items\[2\]\.at: marker "zz" is not defined/);
  });

  it("refuses a stack taller than the column, too many lines in one block, and company in its scene", () => {
    const tall = stack(Array.from({ length: 8 }, () => ({ kind: "code" as const, lines: ["a", "b", "c", "d"] })));
    const v1 = validatePart(part([tall]));
    if (v1.ok) throw new Error("should fail");
    expect(v1.errors.join("\n")).toMatch(/elements\[0\]\.items: \d+ px tall, the column holds 1400/);

    const wordy = stack([
      { kind: "title", text: "A title that goes on and on and on, well past what two lines can hold here" },
    ]);
    const v2 = validatePart(part([wordy]));
    if (v2.ok) throw new Error("should fail");
    expect(v2.errors.join("\n")).toMatch(/items\[0\]\.text: \d lines at 84 px, at most 2/);

    const crowded = part([
      stack([{ kind: "line", text: "x" }]),
      { type: "pill", at: "a", x: 60, y: 300, text: "p", color: "ink" },
    ]);
    const v3 = validatePart(crowded);
    if (v3.ok) throw new Error("should fail");
    expect(v3.errors.join("\n")).toMatch(/elements\[0\]: a stack fills its scene's board/);
  });

  it("refuses an item that shows before its stack", () => {
    const v = validatePart(part([stack([{ kind: "line", text: "early", at: "a" }], { at: "b" })]));
    if (v.ok) throw new Error("should fail");
    expect(v.errors.join("\n")).toMatch(/items\[0\]\.at: marker \[a\] comes before its stack's \[b\]/);
  });

  it("compiles into text, pill and code elements, each at its own marker", async () => {
    const { compilePart } = await import("../../src/scene/compile");
    const { FakeTts } = await import("../../src/tts/fake");
    const { timed } = await compilePart(
      part([
        stack([
          { kind: "title", text: "Hi" },
          { kind: "pill", text: "later", at: "b" },
          { kind: "code", lines: ["const a = 1;"], highlight: [{ at: "c", from: 0, to: 0 }] },
        ]),
      ]) as never,
      new FakeTts(),
      1,
      "",
    );
    expect(timed.elements.map((e) => e.type)).toEqual(["text", "pill", "code"]);
    expect(timed.elements[1]!.t0).toBeGreaterThan(timed.elements[0]!.t0);
    const code = timed.elements[2] as Extract<(typeof timed.elements)[number], { type: "code" }>;
    expect(code.highlight![0]!.t0).toBeGreaterThan(timed.elements[1]!.t0);
  });
});
