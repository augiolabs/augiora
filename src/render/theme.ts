import type { Color } from "../scene/types";

/**
 * The blog's board tokens (fuszti.com global.css), dark only. The player still paints from this constant.
 * A creator's own colours are a `Theme` document (`src/theme/validate.ts`); threading that through the
 * renderer is M2, and until then this stays the only palette the frames use.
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

export const colorOf = (c: Color): string => THEME[c];
