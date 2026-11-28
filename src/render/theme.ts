import type { Color } from "../scene/types";

/** The blog's board tokens (fuszti.com global.css), dark only. No other colours are allowed. */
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

export const W = 1080;
export const H = 1920;

export const colorOf = (c: Color): string => THEME[c];
