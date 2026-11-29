import { describe, expect, it } from "vitest";
import { estimateTextWidth } from "../../src/scene/photo";
import { TEXT_LINE, type AuthoredPart } from "../../src/scene/types";
import { SAFE, validatePart } from "../../src/scene/validate";

function part(): any {
  return {
    title: "Setup",
    narration: "First [install] we install. Then [config] we configure.",
    scenes: [
      {
        at: "install",
        elements: [{ type: "text", at: "s", x: 60, y: 180, text: "Install", size: 40, color: "ink" }],
      },
    ],
  };
}

function expectError(input: unknown, path: string) {
  const r = validatePart(input);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.errors.some((e) => e.includes(path))).toBe(true);
}

describe("validatePart", () => {
  it("accepts a minimal part", () => {
    const r = validatePart(part());
    expect(r.ok).toBe(true);
  });

  it("accepts every element type and a followup", () => {
    const p = part();
    p.scenes[0].elements = [
      {
        type: "text",
        at: "install",
        until: "config",
        x: 540,
        y: 180,
        text: "Hi",
        size: 40,
        color: "ink",
        maxWidth: 400,
        align: "center",
      },
      { type: "box", at: "s", x: 60, y: 300, w: 300, h: 100, title: "A", sub: "b", color: "muted" },
      { type: "pill", at: "config", x: 60, y: 500, text: "ok", color: "emphasis" },
      {
        type: "arrow",
        at: "install",
        until: "end",
        points: [
          [60, 600],
          [200, 700],
        ],
        color: "link",
        dashed: true,
        label: "go",
      },
      {
        type: "code",
        at: "config",
        x: 60,
        y: 800,
        w: 600,
        lines: ["const a = 1;"],
        highlight: [{ at: "end", from: 0, to: 0 }],
      },
    ];
    p.followup = { question: "Why?", research: true, sources: [{ title: "Doc", url: "https://example.com/a" }] };
    expect(validatePart(p).ok).toBe(true);
  });

  it("rejects non-object input", () => {
    expectError(null, "part");
  });

  it("rejects unknown fields", () => {
    const p = part();
    p.scenes[0].elements[0].bogus = 1;
    expectError(p, "scenes[0].elements[0].bogus");
  });

  it("rejects an unknown element type", () => {
    const p = part();
    p.scenes[0].elements[0].type = "image";
    expectError(p, "scenes[0].elements[0].type");
  });

  it("rejects x 1021", () => {
    const p = part();
    p.scenes[0].elements[0].x = 1021;
    expectError(p, "scenes[0].elements[0].x");
  });

  it("rejects y 1561", () => {
    const p = part();
    p.scenes[0].elements[0].y = 1561;
    expectError(p, "scenes[0].elements[0].y");
  });

  it("rejects a code line of 41 characters", () => {
    const p = part();
    p.scenes[0].elements[0] = { type: "code", at: "s", x: 60, y: 180, w: 600, lines: ["a".repeat(41)] };
    expectError(p, "scenes[0].elements[0].lines[0]");
  });

  it("rejects a color outside the four names", () => {
    const p = part();
    p.scenes[0].elements[0].color = "#ff0000";
    expectError(p, "scenes[0].elements[0].color");
  });

  it("rejects a javascript: source url", () => {
    const p = part();
    p.followup = { question: "Q", research: true, sources: [{ title: "x", url: "javascript:alert(1)" }] };
    expectError(p, "followup.sources[0].url");
  });

  it("rejects a marker not found in the narration", () => {
    const p = part();
    p.scenes[0].at = "never";
    expectError(p, "scenes[0].at");
  });

  it("rejects research true with no sources", () => {
    const p = part();
    p.followup = { question: "Q", research: true, sources: [] };
    expectError(p, "followup.sources");
  });

  it("rejects narration over 1200 characters", () => {
    const p = part();
    p.narration = "First [install] we install. " + "a".repeat(1200);
    expectError(p, "narration");
  });

  it("rejects over 40 elements", () => {
    const p = part();
    p.scenes[0].elements = Array.from({ length: 41 }, () => ({
      type: "pill",
      at: "s",
      x: 60,
      y: 180,
      text: "a",
      color: "ink",
    }));
    expectError(p, "scenes");
  });

  it("counts the 40 element cap across scenes", () => {
    const p = part();
    const pill = { type: "pill", at: "s", x: 60, y: 180, text: "a", color: "ink" };
    p.scenes[0].elements = Array.from({ length: 21 }, () => ({ ...pill }));
    p.scenes.push({ at: "config", elements: Array.from({ length: 20 }, () => ({ ...pill })) });
    expectError(p, "scenes");
  });

  it("rejects a plain word that is not bracketed in the narration", () => {
    const p = part();
    p.narration = "First install, then configure. [install]";
    p.scenes[0].elements[0].at = "configure";
    expectError(p, "scenes[0].elements[0].at");
  });

  it("does not take markers from caption|spoken markup", () => {
    const p = part();
    p.narration = "First [install] {caption [ghost]|spoken words}.";
    p.scenes[0].elements[0].until = "spoken";
    expectError(p, "scenes[0].elements[0].until");
  });

  it("rejects an undefined until marker", () => {
    const p = part();
    p.scenes[0].elements[0].until = "nowhere";
    expectError(p, "scenes[0].elements[0].until");
  });

  it("rejects scenes out of narration order", () => {
    const p = part();
    p.scenes = [
      { at: "config", elements: [{ type: "pill", at: "s", x: 60, y: 400, text: "b", color: "ink" }] },
      { at: "install", elements: [] },
    ];
    expectError(p, "scenes[1].at");
  });

  it("accepts scenes at the same marker (equal positions)", () => {
    const p = part();
    p.scenes.push({ at: "install", elements: [] });
    expect(validatePart(p).ok).toBe(true);
  });

  it("rejects an until that comes before at", () => {
    const p = part();
    p.scenes[0].elements[0].at = "config";
    p.scenes[0].elements[0].until = "install";
    expectError(p, "scenes[0].elements[0].until");
  });

  it("rejects an element that starts after its scene ends", () => {
    const p = part();
    p.narration = "First [install] we install. Then [config] we configure. [later]Later still.";
    p.scenes.push({ at: "config", elements: [] });
    p.scenes[0].elements[0].at = "later";
    expectError(p, "scenes[0].elements[0].at");
  });

  it("accepts until at the same position as at, and the reserved names", () => {
    const p = part();
    p.scenes[0].elements[0].until = "install";
    expect(validatePart(p).ok).toBe(true);
    p.scenes[0].elements[0].until = "s";
    expect(validatePart(p).ok).toBe(true);
  });

  it("rejects a marker that appears only inside a caption", () => {
    const p = part();
    p.narration = "First [install] we install. {shown [ghost]|a ghost appears}.";
    p.scenes[0].elements[0].at = "ghost";
    expectError(p, "scenes[0].elements[0].at");
  });

  it("rejects an undefined highlight marker", () => {
    const p = part();
    p.scenes[0].elements[0] = {
      type: "code",
      at: "s",
      x: 60,
      y: 180,
      w: 600,
      lines: ["a"],
      highlight: [{ at: "nowhere", from: 0, to: 0 }],
    };
    expectError(p, "scenes[0].elements[0].highlight[0].at");
  });

  it("rejects a numeric at", () => {
    const p = part();
    p.scenes[0].elements[0].at = 0;
    expectError(p, "scenes[0].elements[0].at");
  });

  it("rejects reserved names s and end as narration markers", () => {
    for (const r of ["s", "end"]) {
      const p = part();
      p.narration += ` [${r}]`;
      expectError(p, "narration");
    }
  });

  it("rejects reserved names as a scene at", () => {
    const p = part();
    p.scenes[0].at = "s";
    expectError(p, "scenes[0].at");
  });

  it("rejects text that cannot fit the safe area", () => {
    const p = part();
    p.scenes[0].elements[0] = { type: "text", at: "s", x: 60, y: 180, text: "a".repeat(50), size: 40, color: "ink" };
    expectError(p, "scenes[0].elements[0].text");
  });

  it("rejects text under the 36 px phone minimum and accepts 36", () => {
    const p = part();
    p.scenes[0].elements[0].size = 35;
    expectError(p, "scenes[0].elements[0].size");
    p.scenes[0].elements[0].size = 36;
    expect(validatePart(p).ok).toBe(true);
  });

  it("rejects a word wider than its maxWidth", () => {
    const p = part();
    p.scenes[0].elements[0] = {
      type: "text",
      at: "s",
      x: 60,
      y: 180,
      text: "a".repeat(20),
      size: 40,
      color: "ink",
      maxWidth: 300,
    };
    const r = validatePart(p);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.includes("scenes[0].elements[0].text"))).toBe(true);
      expect(r.errors.join("\n")).toContain("longest word is about 400 px wide, past maxWidth 300");
    }
  });

  it("accepts text that wraps inside maxWidth and the safe area", () => {
    const p = part();
    p.scenes[0].elements[0] = {
      type: "text",
      at: "s",
      x: 104,
      y: 320,
      text: "Recent macOS, Ubuntu or Windows with WSL",
      size: 56,
      color: "ink",
      maxWidth: 500,
    };
    const r = validatePart(p);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("still rejects that label when maxWidth is omitted, because the renderer will not wrap it", () => {
    const p = part();
    p.scenes[0].elements[0] = {
      type: "text",
      at: "s",
      x: 104,
      y: 320,
      text: "Recent macOS, Ubuntu or Windows with WSL",
      size: 56,
      color: "ink",
    };
    const r = validatePart(p);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join("\n")).toContain("set a larger maxWidth");
  });

  it("accepts wrapped text whose last baseline lands on 1560 and rejects one line more", () => {
    const p = part();
    const text = "alpha beta gamma";
    const size = 40;
    const step = size * TEXT_LINE;
    p.scenes[0].elements[0] = {
      type: "text",
      at: "s",
      x: 60,
      y: SAFE.y1 - 2 * step,
      text,
      size,
      color: "ink",
      maxWidth: estimateTextWidth("alpha beta", size) - 1,
    };
    expect(validatePart(p).ok).toBe(true);
    p.scenes[0].elements[0].y = SAFE.y1 - step;
    const r = validatePart(p);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join("\n")).toContain(`below ${SAFE.y1}`);
  });

  it("rejects a wrapped line that runs past the safe area, for left, center and right", () => {
    const text = "hello world";
    const size = 40;
    const width = estimateTextWidth(text, size);
    const label = (x: number, align?: string) => {
      const p = part();
      p.scenes[0].elements[0] = {
        type: "text",
        at: "s",
        x,
        y: 180,
        text,
        size,
        color: "ink",
        maxWidth: width,
        ...(align ? { align } : {}),
      };
      return p;
    };
    expect(validatePart(label(SAFE.x1 - width)).ok).toBe(true);
    expectError(label(SAFE.x1 - width + 1), "scenes[0].elements[0].text");
    expect(validatePart(label(SAFE.x0 + width / 2, "center")).ok).toBe(true);
    expectError(label(SAFE.x0 + width / 2 - 1, "center"), "scenes[0].elements[0].text");
    expect(validatePart(label(SAFE.x0 + width, "right")).ok).toBe(true);
    expectError(label(SAFE.x0 + width - 1, "right"), "scenes[0].elements[0].text");
  });

  it("rejects an arrow point outside the safe area", () => {
    const p = part();
    p.scenes[0].elements[0] = {
      type: "arrow",
      at: "s",
      points: [
        [60, 180],
        [1100, 200],
      ],
      color: "ink",
    };
    expectError(p, "scenes[0].elements[0].points[1]");
  });

  it("rejects a code element that runs below the safe area", () => {
    const p = part();
    p.scenes[0].elements[0] = { type: "code", at: "s", x: 60, y: 1500, w: 600, lines: ["a", "b"] };
    expectError(p, "scenes[0].elements[0].lines");
  });

  it("accepts a code element that ends exactly at 1560", () => {
    const p = part();
    p.scenes[0].elements[0] = { type: "code", at: "s", x: 60, y: 1560 - 44 * 2, w: 600, lines: ["a", "b"] };
    expect(validatePart(p).ok).toBe(true);
  });

  it("rejects duplicate marker names in the narration", () => {
    const p = part();
    p.narration += " again [install]";
    expectError(p, "narration");
  });

  it("types marker names as strings", () => {
    const literal: AuthoredPart = {
      title: "t",
      narration: "[a] hi",
      scenes: [
        { at: "a", elements: [{ type: "pill", at: "s", until: "end", x: 60, y: 180, text: "x", color: "ink" }] },
      ],
    };
    expect(validatePart(literal).ok).toBe(true);
  });
});
