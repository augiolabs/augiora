import { FONT_MENU, THEME } from "../render/theme";

export { FONT_MENU };

/**
 * The theme document a creator ships inside `augio.json`, validated here and (when M2 lands) painted
 * by the player. `THEME` in `src/render/theme.ts` is the palette the frames use until then.
 *
 * Decisions, and why, are in `docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md`
 * under "Schema the validator pins".
 */

export type SerifFamily = (typeof FONT_MENU.serif)[number];
export type SansFamily = (typeof FONT_MENU.sans)[number];
export type MonoFamily = (typeof FONT_MENU.mono)[number];

/** Avatar file name, creator initials, or the built-in V.F.A monogram. Lives on `theme`, not beside it. */
export type Presence = { kind: "avatar"; image: string } | { kind: "initials"; text?: string } | { kind: "monogram" };

export type ThemeColors = {
  bg: string;
  ink: string;
  muted: string;
  rule: string;
  emphasis: string;
  link: string;
};

export type Theme = {
  colors: ThemeColors;
  /** Family names from `FONT_MENU`, not CSS stacks. Sans is not a field yet (see `FONT_MENU`). */
  fonts: { serif: SerifFamily; mono: MonoFamily };
  presence: Presence;
};

/**
 * Minimum WCAG 2 contrast against `colors.bg`. `rule` is absent on purpose: it is a hairline and the
 * flat colour behind media that has not loaded, and the shipped `#2B2C2D` on `#101112` is about 1.35:1.
 * A 3:1 floor would reject the only theme the product ships. The three text roles are large (36 px and up).
 */
export const CONTRAST_FLOORS = { ink: 4.5, muted: 3, emphasis: 3, link: 3 } as const;

type TextRole = keyof typeof CONTRAST_FLOORS;

const HEX = /^#[0-9A-Fa-f]{6}$/;
/** A version path is lowercase (`safeFilePath`), and SVG is never an avatar. */
const AVATAR_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.(webp|png|jpe?g)$/;
const INITIALS = /^\p{L}{1,4}$/u;
const COLOR_KEYS = ["bg", "ink", "muted", "rule", "emphasis", "link"] as const;
const PRESENCE_KINDS = ["avatar", "initials", "monogram"] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number | null {
  if (!HEX.test(hex)) return null;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * WCAG 2 contrast ratio of two `#RRGGBB` colours (1 for identical colours, 21 for black on white).
 * Null when either value is not 6-digit hex, so a skill can report the ratio it found next to
 * `CONTRAST_FLOORS` without copying the formula. The comparison is not rounded: 4.49 fails a 4.5 floor.
 */
export function contrastRatio(a: string, b: string): number | null {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function quotedFamily(stack: string): string {
  const m = /^"([^"]+)"/.exec(stack);
  if (!m?.[1]) throw new Error(`THEME font stack must start with a quoted family, not ${JSON.stringify(stack)}`);
  return m[1];
}

function familyIn<R extends "serif" | "mono">(role: R, name: string): (typeof FONT_MENU)[R][number] {
  if (!(FONT_MENU[role] as readonly string[]).includes(name)) {
    throw new Error(`${name} is the family in THEME.${role}, but it is not in FONT_MENU.${role}`);
  }
  return name as (typeof FONT_MENU)[R][number];
}

/**
 * The platform default: `THEME`'s six colours, the two families those stacks name, and the monogram.
 * No avatar file, so it passes `validateTheme` with no file list. The player draws this look today.
 */
export const DEFAULT_THEME: Theme = {
  colors: {
    bg: THEME.bg,
    ink: THEME.ink,
    muted: THEME.muted,
    rule: THEME.rule,
    emphasis: THEME.emphasis,
    link: THEME.link,
  },
  fonts: { serif: familyIn("serif", quotedFamily(THEME.serif)), mono: familyIn("mono", quotedFamily(THEME.mono)) },
  presence: { kind: "monogram" },
};

function known(o: Obj, path: string, allowed: readonly string[], err: (path: string, msg: string) => void): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) err(`${path}.${k}`, `unknown field (allowed: ${allowed.join(", ")})`);
  }
}

/**
 * The path an avatar image occupies in a version. `image` is the file name only, so a theme cannot
 * point at a URL or at a file outside `assets/`.
 */
export function avatarPath(image: string): string {
  return `assets/${image}`;
}

/**
 * Checks a theme document. Hex only, contrast floors (`CONTRAST_FLOORS`; `rule` has none), font names
 * in `FONT_MENU` for their role, and — when `files` is given — an avatar's image present at `assets/<name>`
 * with a safe type (webp, jpeg, png; never SVG).
 *
 * `files` omitted skips only the existence check, so a skill can judge a proposed palette before the
 * avatar is saved. Publish always passes the version's paths, and a missing avatar fails there.
 * Hex is returned upper case. The same function is what the Worker and the creator CLI call.
 */
export function validateTheme(
  x: unknown,
  files?: readonly string[],
): { ok: true; theme: Theme } | { ok: false; errors: string[] } {
  if (!isObj(x)) return { ok: false, errors: ["theme: must be an object with colors, fonts and presence"] };
  const errors: string[] = [];
  const err = (path: string, msg: string) => errors.push(`${path}: ${msg}`);
  for (const k of Object.keys(x)) {
    if (!["colors", "fonts", "presence"].includes(k)) err(k, "unknown field (allowed: colors, fonts, presence)");
  }

  const colors = readColors(x.colors, err);
  const fonts = readFonts(x.fonts, err);
  const presence = readPresence(x.presence, files, errors, err);
  if (colors) checkContrast(colors, err);

  if (errors.length || !colors || !fonts || !presence) return { ok: false, errors };
  return { ok: true, theme: { colors, fonts, presence } };
}

function readHex(v: unknown, path: string, err: (path: string, msg: string) => void): string | undefined {
  if (typeof v !== "string" || !HEX.test(v)) {
    err(path, `hex must be #RRGGBB, not ${JSON.stringify(v)}`);
    return undefined;
  }
  return v.toUpperCase();
}

function readColors(v: unknown, err: (path: string, msg: string) => void): ThemeColors | undefined {
  if (!isObj(v)) {
    err("colors", "must be an object with bg, ink, muted, rule, emphasis and link");
    return undefined;
  }
  known(v, "colors", COLOR_KEYS, err);
  const out = {} as ThemeColors;
  let ok = true;
  for (const key of COLOR_KEYS) {
    const hex = readHex(v[key], `colors.${key}`, err);
    if (hex === undefined) ok = false;
    else out[key] = hex;
  }
  return ok ? out : undefined;
}

function readFonts(v: unknown, err: (path: string, msg: string) => void): Theme["fonts"] | undefined {
  if (!isObj(v)) {
    err("fonts", "must be an object with serif and mono");
    return undefined;
  }
  known(v, "fonts", ["serif", "mono"], err);
  const serif = readFamily("serif", v.serif, err);
  const mono = readFamily("mono", v.mono, err);
  if (!serif || !mono) return undefined;
  return { serif, mono };
}

function readFamily<R extends "serif" | "mono">(
  role: R,
  v: unknown,
  err: (path: string, msg: string) => void,
): (typeof FONT_MENU)[R][number] | undefined {
  if (typeof v !== "string" || !(FONT_MENU[role] as readonly string[]).includes(v)) {
    err(`fonts.${role}`, `off-menu ${JSON.stringify(v)} (the ${role} menu is ${FONT_MENU[role].join(", ")})`);
    return undefined;
  }
  return v as (typeof FONT_MENU)[R][number];
}

function checkContrast(colors: ThemeColors, err: (path: string, msg: string) => void): void {
  for (const role of Object.keys(CONTRAST_FLOORS) as TextRole[]) {
    const ratio = contrastRatio(colors[role], colors.bg);
    const floor = CONTRAST_FLOORS[role];
    // readColors only builds a ThemeColors from valid hex, so the ratio is a number here.
    if (ratio !== null && ratio < floor) {
      err(`colors.${role}`, `contrast ${ratio.toFixed(2)}:1 is below ${floor}:1 against colors.bg`);
    }
  }
}

function readPresence(
  v: unknown,
  files: readonly string[] | undefined,
  errors: string[],
  err: (p: string, m: string) => void,
): Presence | undefined {
  if (!isObj(v)) {
    err("presence", "must be an object with kind avatar, initials or monogram");
    return undefined;
  }
  const before = errors.length;
  const kind = v.kind;
  if (kind === "monogram") {
    known(v, "presence", ["kind"], err);
    return errors.length === before ? { kind: "monogram" } : undefined;
  }
  if (kind === "initials") {
    known(v, "presence", ["kind", "text"], err);
    if (v.text === undefined) return errors.length === before ? { kind: "initials" } : undefined;
    if (typeof v.text !== "string" || !INITIALS.test(v.text)) {
      err("presence.text", `must be 1 to 4 letters, not ${JSON.stringify(v.text)}`);
      return undefined;
    }
    return errors.length === before ? { kind: "initials", text: v.text } : undefined;
  }
  if (kind === "avatar") {
    known(v, "presence", ["kind", "image"], err);
    const image = v.image;
    if (typeof image !== "string" || !AVATAR_NAME.test(image)) {
      err(
        "presence.image",
        `must be a lowercase file name ending in .webp, .png, .jpg or .jpeg, not ${JSON.stringify(image)}`,
      );
      return undefined;
    }
    const path = avatarPath(image);
    // No file list: the name is safe, and the skill has not assembled the version yet.
    if (files !== undefined && !files.includes(path)) {
      err("presence.image", `missing avatar file ${JSON.stringify(path)}`);
    }
    if (errors.length !== before) return undefined;
    return { kind: "avatar", image };
  }
  err("presence.kind", `must be ${PRESENCE_KINDS.join(", ")}, not ${JSON.stringify(kind)}`);
  return undefined;
}
