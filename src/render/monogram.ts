import { H, W, activeTheme } from "./theme";
import type { DrawOp } from "./frame";
import { glowAt } from "./onsets";
import type { TimedPart } from "../scene/types";

/** The 14 pieces of the blog favicon (public/favicon.svg), in its viewBox units. */
const PIECES: [number, number, number, number][] = [
  [10, 12, 36, 12],
  [36, 12, 62, 12],
  [10, 12, 23, 34],
  [23, 34, 36, 56],
  [62, 12, 49, 34],
  [49, 34, 36, 56],
  [36, 12, 23, 34],
  [23, 34, 10, 56],
  [36, 12, 49, 34],
  [49, 34, 62, 56],
  [23, 34, 36, 34],
  [36, 34, 49, 34],
  [36, 12, 36, 34],
  [36, 34, 36, 56],
];

/**
 * The monogram is the speaker's presence (a face-cam picture-in-picture, not a watermark): it takes this share of
 * the frame width, sits bottom-right with its right edge on the scene safe area edge and its bottom one side
 * margin above the frame bottom, so it forms one bottom band with the captions on its left.
 */
export const MONOGRAM_WIDTH_RATIO = 0.22;
/** Frame side margin: the scene safe area starts this far from each edge (canvas px). */
const MARGIN = 60;
const SCALE = (MONOGRAM_WIDTH_RATIO * W) / 52; // the pieces span x 10..62, y 12..56 in favicon units
/** The six closed triangular facets the pieces enclose, as favicon points; one lights up per syllable onset. */
const FACETS: [number, number][][] = [
  [
    [10, 12],
    [36, 12],
    [23, 34],
  ],
  [
    [36, 12],
    [62, 12],
    [49, 34],
  ],
  [
    [36, 12],
    [23, 34],
    [36, 34],
  ],
  [
    [36, 12],
    [36, 34],
    [49, 34],
  ],
  [
    [23, 34],
    [36, 34],
    [36, 56],
  ],
  [
    [36, 34],
    [49, 34],
    [36, 56],
  ],
];
const CX = W - MARGIN - 26 * SCALE;
/** Bottom of the monogram's strokes; the caption block's last baseline sits here too. */
export const MONOGRAM_BOTTOM = H - MARGIN;
const CY = MONOGRAM_BOTTOM - 22 * SCALE;
/** How far a piece drifts outward from the centre at full voice level, in favicon units. */
const DRIFT = 3 * SCALE;
/** Chalk stroke width: a hairline that scales gently with size. */
const STROKE = Math.max(2.4, 0.7 * SCALE);
/** Soft chalk halo around a lit piece: stacked round strokes, widest and faintest first (widths in favicon units). */
const HALO: [width: number, alpha: number][] = [
  [7 * SCALE, 0.05],
  [4 * SCALE, 0.09],
];
const HALF = 4 * SCALE + DRIFT; // half the widest halo plus drift
/** Everything the monogram draws (drift and halo included) stays inside this box; scenes and captions stay out of it. */
export const MONOGRAM_BOX = {
  x0: CX - 26 * SCALE - HALF,
  x1: CX + 26 * SCALE + HALF,
  y0: CY - 22 * SCALE - HALF,
  y1: MONOGRAM_BOTTOM + HALF,
} as const;
/** Left edge of the monogram's strokes; captions end a gutter before it. */
export const MONOGRAM_LEFT = CX - 26 * SCALE;

/**
 * The avatar as hairline chalk strokes with no text. Pieces drift outward with voice `level` (0-1).
 * With a `part`, one facet glows as yellow chalk crystal (translucent fill, soft halo) at each syllable-like onset of its narration (see onsets.ts),
 * and the strokes brighten with loudness; while not `speaking` the monogram rests.
 */
export function monogram(level: number, part?: TimedPart, t = 0, speaking = true): DrawOp[] {
  const l = Math.min(1, Math.max(0, level));
  const glow = part && speaking ? glowAt(part, t, l, FACETS.length) : new Array<number>(FACETS.length).fill(0);
  const loud =
    l > 0
      ? l
      : Math.min(
          1,
          glow.reduce((s, v) => s + v, 0),
        );
  const ink = part ? 0.78 + 0.22 * loud : 1;
  const segs = PIECES.map(([x1, y1, x2, y2]) => {
    let dx = (x1 + x2) / 2 - 36;
    let dy = (y1 + y2) / 2 - 34;
    const d = Math.hypot(dx, dy) || 1;
    dx = (dx / d) * DRIFT * l;
    dy = (dy / d) * DRIFT * l;
    return {
      x1: CX + (x1 - 36) * SCALE + dx,
      y1: CY + (y1 - 34) * SCALE + dy,
      x2: CX + (x2 - 36) * SCALE + dx,
      y2: CY + (y2 - 34) * SCALE + dy,
    };
  });
  const at = ([x, y]: [number, number]): [number, number] => {
    // a facet drifts with the pieces: outward from the centre, by its own direction
    const d = Math.hypot(x - 36, y - 34) || 1;
    return [CX + (x - 36) * SCALE + ((x - 36) / d) * DRIFT * l, CY + (y - 34) * SCALE + ((y - 34) / d) * DRIFT * l];
  };
  const halo: DrawOp[] = [];
  const core: DrawOp[] = [];
  FACETS.forEach((f, i) => {
    const v = glow[i]!;
    if (v <= 0.01) return;
    const pts = f.map(at);
    const edges = pts.map((p, k) => {
      const q = pts[(k + 1) % pts.length]!;
      return { x1: p[0], y1: p[1], x2: q[0], y2: q[1] };
    });
    for (const [width, alpha] of HALO)
      for (const e of edges)
        halo.push({ type: "line", ...e, color: activeTheme().emphasis, opacity: alpha * v, width });
    halo.push({ type: "poly", points: pts, color: activeTheme().emphasis, opacity: 0.5 * v });
    for (const e of edges)
      core.push({ type: "line", ...e, color: activeTheme().emphasis, opacity: 0.95 * v, width: STROKE * 1.3 });
  });
  const lines: DrawOp[] = segs.map((s) => ({
    type: "line",
    ...s,
    color: activeTheme().ink,
    opacity: ink,
    width: STROKE,
  }));
  return [...halo, ...lines, ...core];
}

/** Points of the initials' ring: a circle inside the monogram's box, so captions and scenes keep their space. */
const RING_R = 22 * SCALE;
const ring = (r: number): [number, number][] =>
  Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI;
    return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
  });

/**
 * A creator's initials in a hairline ring, in the monogram's place. Its disc fills with the emphasis colour as the
 * voice speaks (loudness, or the syllable onsets when no level is measured), and rests while not `speaking`.
 */
export function initials(text: string, level: number, part?: TimedPart, t = 0, speaking = true): DrawOp[] {
  const theme = activeTheme();
  const l = Math.min(1, Math.max(0, level));
  const glow = part && speaking ? glowAt(part, t, l, FACETS.length) : [];
  const loud =
    l > 0
      ? l
      : Math.min(
          1,
          glow.reduce((s, v) => s + v, 0),
        );
  const pts = ring(RING_R);
  const size = Math.round(RING_R * (text.length > 2 ? 0.62 : 0.8));
  return [
    {
      type: "poly",
      points: ring(RING_R + DRIFT * l),
      color: theme.emphasis,
      opacity: speaking ? 0.12 + 0.45 * loud : 0.08,
    },
    ...pts.map((p, i): DrawOp => {
      const q = pts[(i + 1) % pts.length]!;
      return { type: "line", x1: p[0], y1: p[1], x2: q[0], y2: q[1], color: theme.ink, opacity: 1, width: STROKE };
    }),
    {
      type: "text",
      x: CX,
      y: CY + size * 0.35,
      text,
      font: `500 ${size}px ${theme.serif}`,
      align: "center",
      letterSpacing: 2,
      color: theme.ink,
      opacity: 1,
    },
  ];
}

/** The speaker's mark the active theme asks for: the monogram, or the creator's initials. */
export function presence(level: number, part?: TimedPart, t = 0, speaking = true): DrawOp[] {
  const p = activeTheme().presence;
  return p.kind === "initials" ? initials(p.text, level, part, t, speaking) : monogram(level, part, t, speaking);
}
