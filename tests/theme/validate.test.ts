import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleVersion } from "../../scripts/publish";
import { THEME } from "../../src/render/theme";
import { FakeTts } from "../../src/tts/fake";
import {
  CONTRAST_FLOORS,
  DEFAULT_THEME,
  FONT_MENU,
  contrastRatio,
  validateTheme,
  type Theme,
} from "../../src/theme/validate";
import { compileVersion, parseAugioConfig } from "../../worker/publish-compile";

/** #7A7A7A against the default background is 4.40:1: under the 4.5 floor, and not a 1:1 failure. */
const INK_4_4 = "#7A7A7A";

const VOICE = { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" };
const THREAD = [
  {
    title: "Hello",
    narration: "[a]A short sentence for the test.",
    scenes: [{ at: "a", elements: [] }],
  },
];

const enc = (s: string) => new TextEncoder().encode(s);

function themeWith(patch: {
  colors?: Partial<Theme["colors"]>;
  fonts?: Partial<Theme["fonts"]>;
  presence?: Theme["presence"];
}): unknown {
  return {
    colors: { ...DEFAULT_THEME.colors, ...patch.colors },
    fonts: { ...DEFAULT_THEME.fonts, ...patch.fonts },
    presence: patch.presence ?? DEFAULT_THEME.presence,
  };
}

function textsOf(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  return new Map([...files].filter(([p]) => p.endsWith(".json") || p.endsWith(".md")));
}

/**
 * Writes one augio.json, reads it back, and asks the CLI import, the Worker's parser, the CLI assembler
 * and the Worker's compiler what they think. `assets` are version paths (`assets/face.webp`) that exist on disk.
 */
async function verdictFor(theme: unknown, assets: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "agu-theme-"));
  const dir = join(root, "content", "tiny");
  mkdirSync(dir, { recursive: true });
  try {
    const file = join(dir, "augio.json");
    writeFileSync(file, JSON.stringify({ title: "Intro", language: "en", voice: VOICE, theme }));
    writeFileSync(join(dir, "thread.json"), JSON.stringify(THREAD));
    for (const path of assets) {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(join(dir, path), "img");
    }
    const text = readFileSync(file, "utf8");
    const parsed = JSON.parse(text) as { theme: unknown };
    const planned = ["augio.json", "thread.json", ...assets];
    const cli = validateTheme(parsed.theme, planned);
    const worker = parseAugioConfig(parsed, planned);
    let assembled = "";
    let files: Map<string, Uint8Array> | undefined;
    try {
      files = (await assembleVersion({ root, slug: "tiny", tts: new FakeTts(), contentDir: join(root, "content") }))
        .files;
    } catch (e) {
      assembled = (e as Error).message;
    }
    const compiled = files
      ? await compileVersion({
          handle: "fuszti",
          slug: "tiny",
          version: 1,
          files: textsOf(files),
          paths: new Set(files.keys()),
        })
      : await compileVersion({
          handle: "fuszti",
          slug: "tiny",
          version: 1,
          files: new Map([["augio.json", enc(text)]]),
          paths: new Set(planned),
        });
    return { cli, worker, assembled, compiled };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("validateTheme", () => {
  it("accepts the default theme, whose colours are THEME's", () => {
    expect(DEFAULT_THEME.colors).toEqual({
      bg: THEME.bg,
      ink: THEME.ink,
      muted: THEME.muted,
      rule: THEME.rule,
      emphasis: THEME.emphasis,
      link: THEME.link,
    });
    expect(FONT_MENU.serif).toContain(DEFAULT_THEME.fonts.serif);
    expect(FONT_MENU.mono).toContain(DEFAULT_THEME.fonts.mono);
    expect(validateTheme(DEFAULT_THEME)).toEqual({ ok: true, theme: DEFAULT_THEME });
  });

  it("keeps a serif, a sans and a mono on the menu", () => {
    expect(FONT_MENU.serif.length).toBeGreaterThan(0);
    expect(FONT_MENU.sans.length).toBeGreaterThan(0);
    expect(FONT_MENU.mono.length).toBeGreaterThan(0);
  });

  it("rejects an off-menu font with a named error", () => {
    const v = validateTheme(themeWith({ fonts: { serif: "Papyrus" as Theme["fonts"]["serif"] } }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors).toEqual([expect.stringMatching(/^fonts\.serif: off-menu /)]);
  });

  it("rejects a font that is on another role's menu", () => {
    const v = validateTheme(themeWith({ fonts: { serif: "Inter" as Theme["fonts"]["serif"] } }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors[0]).toMatch(/^fonts\.serif: off-menu "Inter"/);
  });

  it("rejects a 4.4:1 ink with a named error", () => {
    const ratio = contrastRatio(INK_4_4, THEME.bg);
    expect(ratio).toBeGreaterThanOrEqual(4.4);
    expect(ratio).toBeLessThan(CONTRAST_FLOORS.ink);
    const v = validateTheme(themeWith({ colors: { ink: INK_4_4 } }));
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.errors).toEqual(["colors.ink: contrast 4.40:1 is below 4.5:1 against colors.bg"]);
    }
  });

  it("rejects muted text below the 3:1 floor", () => {
    const bg = THEME.bg;
    let muted = "";
    for (let n = 0; n < 256; n++) {
      const h = n.toString(16).padStart(2, "0");
      const ratio = contrastRatio(`#${h}${h}${h}`, bg);
      if (ratio !== null && ratio > 1.5 && ratio < CONTRAST_FLOORS.muted) {
        muted = `#${h}${h}${h}`.toUpperCase();
        break;
      }
    }
    expect(muted).not.toBe("");
    const v = validateTheme(themeWith({ colors: { muted } }));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors[0]).toMatch(/^colors\.muted: contrast .* below 3:1 against colors\.bg$/);
  });

  it("does not floor rule, so the shipped hairline still passes", () => {
    const ratio = contrastRatio(THEME.rule, THEME.bg);
    expect(ratio).toBeLessThan(CONTRAST_FLOORS.muted);
    expect(validateTheme(DEFAULT_THEME).ok).toBe(true);
  });

  it("rejects a missing avatar file with a named error", () => {
    const theme = themeWith({ presence: { kind: "avatar", image: "face.webp" } });
    const v = validateTheme(theme, ["augio.json", "thread.json"]);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors).toEqual(['presence.image: missing avatar file "assets/face.webp"']);
    expect(validateTheme(theme, ["assets/face.webp"]).ok).toBe(true);
    // No file list: the name is safe, and the skill has not assembled the version yet.
    expect(validateTheme(theme).ok).toBe(true);
  });

  it("rejects an svg avatar and a path or URL in the image name", () => {
    for (const image of ["face.svg", "assets/face.webp", "https://evil.test/a.png"]) {
      const v = validateTheme(themeWith({ presence: { kind: "avatar", image } }), [`assets/${image}`]);
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.errors[0]).toMatch(/^presence\.image: must be a lowercase file name/);
    }
  });

  it("accepts initials, including none, and rejects a sentence", () => {
    expect(validateTheme(themeWith({ presence: { kind: "initials" } })).ok).toBe(true);
    expect(validateTheme(themeWith({ presence: { kind: "initials", text: "ÁÉ" } })).ok).toBe(true);
    const bad = validateTheme(themeWith({ presence: { kind: "initials", text: "hello!" } }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]).toMatch(/^presence\.text: must be 1 to 4 letters/);
  });

  it("stores hex in upper case and refuses a named colour", () => {
    const v = validateTheme(themeWith({ colors: { rule: "#2b2c2d" } }));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.theme.colors.rule).toBe("#2B2C2D");
    const named = validateTheme(themeWith({ colors: { ink: "black" } }));
    expect(named.ok).toBe(false);
    if (!named.ok) expect(named.errors[0]).toMatch(/^colors\.ink: hex /);
  });

  it("refuses a sans slot until the board has one", () => {
    const theme = themeWith({});
    (theme as { fonts: { sans?: string } }).fonts.sans = "Inter";
    const v = validateTheme(theme);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors[0]).toMatch(/^fonts\.sans: unknown field/);
  });

  it("reports black on white as 21:1", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
    expect(contrastRatio("#FFFFFF", "#000000")).toBe(21);
    expect(contrastRatio("red", "#FFFFFF")).toBeNull();
  });
});

describe("the CLI and the Worker agree on one file", () => {
  it("rejects an off-menu font with the same errors", async () => {
    const r = await verdictFor(themeWith({ fonts: { serif: "Papyrus" as Theme["fonts"]["serif"] } }));
    expect(r.cli.ok).toBe(false);
    expect(r.worker.ok).toBe(false);
    if (!r.cli.ok && !r.worker.ok) expect(r.worker.errors).toEqual(r.cli.errors);
    expect(r.compiled.ok).toBe(false);
    if (!r.compiled.ok) expect(r.assembled.split("\n")).toEqual(r.compiled.errors);
    expect(r.assembled).toMatch(/fonts\.serif: off-menu/);
  });

  it("rejects a missing avatar file with the same errors", async () => {
    const r = await verdictFor(themeWith({ presence: { kind: "avatar", image: "face.webp" } }));
    expect(r.cli.ok).toBe(false);
    expect(r.worker.ok).toBe(false);
    if (!r.cli.ok && !r.worker.ok) expect(r.worker.errors).toEqual(r.cli.errors);
    expect(r.compiled.ok).toBe(false);
    if (!r.compiled.ok) expect(r.assembled.split("\n")).toEqual(r.compiled.errors);
    expect(r.assembled).toMatch(/presence\.image: missing avatar file/);
  });

  it("accepts the default theme, and the published config carries it", async () => {
    const r = await verdictFor(DEFAULT_THEME);
    expect(r.cli.ok).toBe(true);
    expect(r.worker.ok).toBe(true);
    expect(r.assembled).toBe("");
    expect(r.compiled.ok).toBe(true);
    if (r.cli.ok && r.worker.ok && r.compiled.ok) {
      expect(r.worker.config.theme).toEqual(r.cli.theme);
      expect(r.compiled.config.theme).toEqual(r.cli.theme);
    }
  });

  it("accepts an avatar that is among the version's files", async () => {
    const r = await verdictFor(themeWith({ presence: { kind: "avatar", image: "face.webp" } }), ["assets/face.webp"]);
    expect(r.cli.ok).toBe(true);
    expect(r.compiled.ok).toBe(true);
    if (r.cli.ok && r.compiled.ok)
      expect(r.compiled.config.theme?.presence).toEqual({ kind: "avatar", image: "face.webp" });
  });
});
