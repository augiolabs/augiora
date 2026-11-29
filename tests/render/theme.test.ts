import { afterEach, describe, expect, it } from "vitest";
import { frameAt, type DrawOp } from "../../src/render/frame";
import { THEME, activeTheme, initialsOf, setTheme } from "../../src/render/theme";
import type { TimedPart } from "../../src/scene/types";
import { DEFAULT_THEME, type Theme } from "../../src/theme/validate";

const LIGHT: Theme = {
  colors: {
    bg: "#FBF8F3",
    ink: "#1B2A4A",
    muted: "#5B6475",
    rule: "#E3DED6",
    emphasis: "#C2410C",
    link: "#1D4ED8",
  },
  fonts: { serif: "Source Serif 4", mono: "JetBrains Mono" },
  presence: { kind: "initials", text: "AL" },
};

const part: TimedPart = {
  n: 1,
  title: "t",
  kind: "main",
  audioUrl: "/a.wav",
  durationSec: 10,
  captions: [{ text: "hello", t0: 0, t1: 2 }],
  pauses: [],
  elements: [
    { type: "text", at: "a", x: 60, y: 200, text: "Hi", size: 60, color: "ink", t0: 0, t1: 10 },
    { type: "code", at: "a", x: 60, y: 400, w: 900, lines: ["const a = 1;"], t0: 0, t1: 10 },
  ],
};

const texts = (ops: DrawOp[]) => ops.filter((o): o is Extract<DrawOp, { type: "text" }> => o.type === "text");

afterEach(() => setTheme(undefined));

describe("setTheme", () => {
  it("paints frames in the creator's colours and fonts, then back in the default", () => {
    setTheme(LIGHT, "Augio Labs");
    const ops = frameAt(part, 1, 0);
    const hi = texts(ops).find((o) => o.text === "Hi")!;
    expect(hi.color).toBe("#1B2A4A");
    expect(hi.font).toContain('"Source Serif 4"');
    expect(texts(ops).find((o) => o.text === "const a = 1;")!.font).toContain('"JetBrains Mono"');
    setTheme(undefined);
    expect(texts(frameAt(part, 1, 0)).find((o) => o.text === "Hi")!.color).toBe(THEME.ink);
  });

  it("draws the creator's initials in place of the monogram, and the monogram for the default", () => {
    setTheme(LIGHT);
    expect(texts(frameAt(part, 1, 0)).some((o) => o.text === "AL")).toBe(true);
    setTheme(DEFAULT_THEME);
    expect(activeTheme().presence).toEqual({ kind: "monogram" });
    expect(texts(frameAt(part, 1, 0)).some((o) => o.text === "AL")).toBe(false);
  });

  it("derives initials from the creator's name when the theme gives none; an avatar shows them until images load", () => {
    expect(setTheme({ ...LIGHT, presence: { kind: "initials" } }, "Augio Labs").presence).toEqual({
      kind: "initials",
      text: "AL",
    });
    expect(setTheme({ ...LIGHT, presence: { kind: "avatar", image: "face.webp" } }, "Fuszti").presence).toEqual({
      kind: "initials",
      text: "F",
    });
    expect(setTheme({ ...LIGHT, presence: { kind: "initials" } }, "").presence).toEqual({ kind: "monogram" });
  });
});

describe("initialsOf", () => {
  it("takes the first letters of up to two words, in any script", () => {
    expect(initialsOf("Augio Labs")).toBe("AL");
    expect(initialsOf("ádám éva kovács")).toBe("ÁÉ");
    expect(initialsOf("fuszti")).toBe("F");
    expect(initialsOf("  ")).toBe("");
  });
});
