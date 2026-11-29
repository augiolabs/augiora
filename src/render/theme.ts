import type { Color } from "../scene/types";
import type { Theme } from "../theme/validate";

/**
 * The platform's default board (fuszti.com's blackboard tokens). A creator's own look is a `Theme` document
 * (`src/theme/validate.ts`) that `setTheme` turns into the active `RenderTheme`; frames always paint with the active one.
 */
export const THEME = {
  bg: "#101112",
  ink: "#ECEAE3",
  muted: "#8F8E88",
  rule: "#2B2C2D",
  emphasis: "#E8CB6A",
  link: "#8EBBE3",
  /** Font stacks as strings; loading the faces belongs to the player. */
  serif: '"STIX Two Text", "Times New Roman", serif',
  mono: '"IBM Plex Mono", ui-monospace, monospace',
} as const;

/**
 * Family names a theme may name, written exactly as they go in `theme.json` (not as CSS stacks).
 * Each face is under the SIL Open Font License and published on Fontsource with a Latin-ext subset,
 * so Hungarian and Spanish are covered and M2 can bundle the face without a new licence. The two
 * families `THEME` already loads are in here; the player does not load the others yet.
 *
 * Sans is on the menu because the design asks for a sans family. It is not a `fonts` field yet:
 * prose is the serif and code is the mono, and a `fonts.sans` key is refused until the board uses one.
 */
export const FONT_MENU = {
  serif: ["STIX Two Text", "Source Serif 4", "Literata"],
  sans: ["Source Sans 3", "Inter", "IBM Plex Sans"],
  mono: ["IBM Plex Mono", "JetBrains Mono", "Source Code Pro"],
} as const;

export const W = 1080;
export const H = 1920;

/** What frames paint with: six colours, the two CSS font stacks, and the presence mark in the bottom-right corner. */
export type RenderTheme = {
  bg: string;
  ink: string;
  muted: string;
  rule: string;
  emphasis: string;
  link: string;
  serif: string;
  mono: string;
  presence: { kind: "monogram" } | { kind: "initials"; text: string };
};

const FALLBACK = { serif: '"Times New Roman", serif', mono: "ui-monospace, monospace" } as const;

/** A font-menu family as a CSS stack with a generic fallback, like THEME's own stacks. */
export const stackOf = (family: string, role: "serif" | "mono"): string => `"${family}", ${FALLBACK[role]}`;

/** Up to two capital letters from a name: "Augio Labs" gives "AL", "fuszti" gives "F". */
export function initialsOf(name: string): string {
  const words = name.match(/\p{L}+/gu) ?? [];
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toLocaleUpperCase())
    .join("");
}

const DEFAULT_RENDER: RenderTheme = {
  bg: THEME.bg,
  ink: THEME.ink,
  muted: THEME.muted,
  rule: THEME.rule,
  emphasis: THEME.emphasis,
  link: THEME.link,
  serif: THEME.serif,
  mono: THEME.mono,
  presence: { kind: "monogram" },
};

let active: RenderTheme = DEFAULT_RENDER;

/** The theme frames paint with now: one augio per page, so one theme. */
export const activeTheme = (): RenderTheme => active;

/**
 * Paints with a creator's theme (validated at publish), or the default without one. `creator` names the initials
 * when the presence asks for initials without text. An avatar shows the creator's initials until the player loads
 * images for it.
 */
export function setTheme(theme?: Theme, creator = ""): RenderTheme {
  if (!theme) return (active = DEFAULT_RENDER);
  const p = theme.presence;
  const initials = p.kind === "initials" && p.text ? p.text : initialsOf(creator);
  active = {
    ...theme.colors,
    serif: stackOf(theme.fonts.serif, "serif"),
    mono: stackOf(theme.fonts.mono, "mono"),
    presence: p.kind === "monogram" || !initials ? { kind: "monogram" } : { kind: "initials", text: initials },
  };
  return active;
}

export const colorOf = (c: Color): string => active[c];

/** `a` moved toward `b` by `t` (0 to 1), both #RRGGBB: a code string's colour between the accent and the ink. */
export function mixColor(a: string, b: string, t: number): string {
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  const out = [1, 3, 5].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t));
  return `#${out.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
