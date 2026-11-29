import { cameraAt, clipBox, clipTime, displayUrl, ellipsize, paneRects, viewRects } from "../scene/clip";
import { CREDIT_LINE, CREDIT_SIZE, CREDIT_SPACING, CREDIT_TOP, wrapWords } from "../scene/photo";
import { CODE_LINE_HEIGHT, type TimedClipPane, type TimedElement, type TimedPart } from "../scene/types";
import { captionOps } from "./captions";
import { presence } from "./monogram";
import { NODE_LABEL_SIZE, labelSizeFor } from "../scene/diagram";
import { tokenize, type Token } from "./syntax";
import { activeTheme, colorOf, mixColor } from "./theme";

type Common = { color: string; opacity: number };
export type DrawOp =
  | (Common & { type: "rect"; x: number; y: number; w: number; h: number; width: number })
  | (Common & { type: "line"; x1: number; y1: number; x2: number; y2: number; width: number; dash?: number[] })
  /** A filled polygon (the monogram's lit facet). */
  | (Common & { type: "poly"; points: [number, number][] })
  | (Common & {
      type: "text";
      x: number;
      y: number;
      text: string;
      font: string;
      align: "left" | "center" | "right";
      letterSpacing?: number;
    })
  /**
   * A camera view of a recording: `key` names the pane's media, the rects are drawImage's source and destination.
   * `color` fills the destination while no frame or poster is available.
   */
  | (Common & {
      type: "video";
      key: string;
      sx: number;
      sy: number;
      sw: number;
      sh: number;
      dx: number;
      dy: number;
      dw: number;
      dh: number;
    })
  /** A camera view of a photo: `key` is its WebP URL; drawn like `video`, with `color` as the placeholder while it loads. */
  | (Common & {
      type: "image";
      key: string;
      sx: number;
      sy: number;
      sw: number;
      sh: number;
      dx: number;
      dy: number;
      dw: number;
      dh: number;
    });

/** Identifies one pane's video in the player: part, element index, pane index. */
export const clipKey = (n: number, element: number, pane: number) => `${n}/${element}/${pane}`;

const FADE = 0.28;
const GROW = 0.45;
const HAIR = 2;
/** The address bar pinned over a web recording: canvas px tall, and its mono text size (about 10 CSS px on a phone). */
export const URL_BAR_H = 52;
const URL_BAR_SIZE = 28;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smallCaps = (size: number) => `small-caps 500 ${size}px ${activeTheme().serif}`;
/** Width in px of `text` set in `font` with `letterSpacing` px between letters. */
export type TextMeasurer = (text: string, font: string, letterSpacing: number) => number;
// Without a measurer (tests, node) text is estimated at 0.5em per character.
const estimate: TextMeasurer = (text, font) => text.length * (Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 0) * 0.5);
let measure: TextMeasurer = estimate;
/** The player injects a canvas-backed measurer once the fonts are loaded; `null` restores the estimate. */
export function setTextMeasurer(m: TextMeasurer | null): void {
  measure = m ?? estimate;
}
const regular = (size: number) => `${size}px ${activeTheme().serif}`;

/** Fades in from t0 and out before t1; with `holdEnd` (the element lasts to the part's end) it stays at full strength. */
function opacityOf(e: { t0: number; t1: number }, t: number, holdEnd = false): number {
  if (t < e.t0 || (t >= e.t1 && !holdEnd)) return 0;
  const out = holdEnd ? 1 : clamp01((e.t1 - t) / FADE);
  return Math.round(Math.min(clamp01((t - e.t0) / FADE), out) * 1e6) / 1e6;
}

function wrap(text: string, font: string, maxWidth?: number): string[] {
  if (!maxWidth) return [text];
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    if (cur && measure(`${cur} ${w}`, font, 0) > maxWidth) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** A box's border drawn on clockwise from its top-left corner as `p` goes 0 to 1; at 1 it is one rect. */
function outlineOps(x: number, y: number, w: number, h: number, color: string, opacity: number, p: number): DrawOp[] {
  if (p >= 1) return [{ type: "rect", x, y, w, h, color, opacity, width: HAIR }];
  const corners: [number, number][] = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
    [x, y],
  ];
  const ops: DrawOp[] = [];
  let left = 2 * (w + h) * p;
  for (let i = 1; i < corners.length && left > 0; i++) {
    const a = corners[i - 1]!;
    const b = corners[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const f = Math.min(1, left / len);
    ops.push({
      type: "line",
      x1: a[0],
      y1: a[1],
      x2: a[0] + (b[0] - a[0]) * f,
      y2: a[1] + (b[1] - a[1]) * f,
      color,
      opacity,
      width: HAIR,
    });
    left -= len;
  }
  return ops;
}

/** An arrow along `pts` grown to `p` (0 to 1), with its head at the tip and its label at the middle segment. */
function arrowOps(
  pts: [number, number][],
  color: string,
  opacity: number,
  p: number,
  dashed?: boolean,
  label?: string,
): DrawOp[] {
  const ops: DrawOp[] = [];
  const segs = pts
    .slice(1)
    .map((q, i) => ({ a: pts[i]!, b: q, len: Math.hypot(q[0] - pts[i]![0], q[1] - pts[i]![1]) }));
  const total = segs.reduce((s, g) => s + g.len, 0);
  let left = total * p;
  let tip = pts[0]!;
  let dir: [number, number] = [1, 0];
  for (const g of segs) {
    if (left <= 0 || g.len === 0) continue;
    const f = Math.min(1, left / g.len);
    tip = [g.a[0] + (g.b[0] - g.a[0]) * f, g.a[1] + (g.b[1] - g.a[1]) * f];
    dir = [(g.b[0] - g.a[0]) / g.len, (g.b[1] - g.a[1]) / g.len];
    ops.push({
      type: "line",
      x1: g.a[0],
      y1: g.a[1],
      x2: tip[0],
      y2: tip[1],
      color,
      opacity,
      width: HAIR,
      ...(dashed ? { dash: [10, 10] } : {}),
    });
    left -= g.len;
  }
  if (total > 0) {
    const head = 16;
    for (const s of [1, -1]) {
      const ang = Math.atan2(dir[1], dir[0]) + Math.PI + s * 0.45;
      ops.push({
        type: "line",
        x1: tip[0],
        y1: tip[1],
        x2: tip[0] + Math.cos(ang) * head,
        y2: tip[1] + Math.sin(ang) * head,
        color,
        opacity,
        width: HAIR,
      });
    }
  }
  if (label && segs.length) {
    const mid = segs[Math.floor(segs.length / 2)]!;
    // Beside a steep segment, above a flat one: the line never runs through its own label.
    const steep = Math.abs(mid.b[1] - mid.a[1]) > Math.abs(mid.b[0] - mid.a[0]);
    ops.push({
      type: "text",
      x: (mid.a[0] + mid.b[0]) / 2 + (steep ? 18 : 0),
      y: (mid.a[1] + mid.b[1]) / 2 + (steep ? 12 : -16),
      text: label,
      font: smallCaps(36),
      letterSpacing: 2.5,
      align: steep ? "left" : "center",
      color: activeTheme().muted,
      opacity,
    });
  }
  return ops;
}

const CODE_SIZE = 36;
/** Where a code panel's file header sits above its first line, and the panel's padding around the lines. */
const CODE_HEADER_GAP = 18;
const CODE_PAD = 14;
/** A hair of letter spacing: canvas then drops the mono's optional ligatures, so `!==` is never drawn as one glyph. */
const CODE_SPACING = 0.01;

/** A code panel: a soft fill, an optional file header and line-number gutter, theme-coloured tokens, highlight bands. */
function codeOps(e: Extract<TimedElement, { type: "code" }>, t: number, o: number): DrawOp[] {
  const theme = activeTheme();
  const mono = `${CODE_SIZE}px ${theme.mono}`;
  const ops: DrawOp[] = [];
  const height = e.lines.length * CODE_LINE_HEIGHT + 2 * CODE_PAD;
  const top = e.y - CODE_PAD;
  ops.push({
    type: "poly",
    points: [
      [e.x - CODE_PAD, top],
      [e.x + e.w, top],
      [e.x + e.w, top + height],
      [e.x - CODE_PAD, top + height],
    ],
    color: theme.rule,
    opacity: 0.55 * o,
  });
  if (e.file) {
    ops.push({
      type: "text",
      x: e.x,
      y: top - CODE_HEADER_GAP,
      text: e.file,
      font: `28px ${theme.mono}`,
      align: "left",
      color: theme.muted,
      opacity: o,
    });
  }
  const active = (e.highlight ?? []).filter((h) => t >= h.t0);
  for (const h of active) {
    const y0 = e.y + h.from * CODE_LINE_HEIGHT;
    const y1 = e.y + (h.to + 1) * CODE_LINE_HEIGHT;
    const band: [number, number][] = [
      [e.x - CODE_PAD, y0],
      [e.x + e.w, y0],
      [e.x + e.w, y1],
      [e.x - CODE_PAD, y1],
    ];
    ops.push({ type: "poly", points: band, color: theme.emphasis, opacity: 0.16 * o });
    ops.push({
      type: "poly",
      points: [
        [e.x - CODE_PAD, y0],
        [e.x - CODE_PAD + 6, y0],
        [e.x - CODE_PAD + 6, y1],
        [e.x - CODE_PAD, y1],
      ],
      color: theme.emphasis,
      opacity: o,
    });
  }
  const lit = (i: number) => active.length === 0 || active.some((h) => i >= h.from && i <= h.to);
  const gutter = e.start !== undefined ? measure("0000", mono, 0) : 0;
  const tint: Record<Token["kind"], string> = {
    plain: theme.ink,
    keyword: theme.link,
    string: mixColor(theme.emphasis, theme.ink, 0.45),
    number: theme.link,
    comment: theme.muted,
  };
  tokenize(e.lines, e.lang).forEach((tokens, i) => {
    const y = e.y + i * CODE_LINE_HEIGHT + CODE_SIZE;
    const lineO = lit(i) ? o : 0.4 * o;
    if (e.start !== undefined)
      ops.push({
        type: "text",
        x: e.x + gutter - measure(" ", mono, 0),
        y,
        text: String(e.start + i),
        font: mono,
        align: "right",
        color: theme.muted,
        opacity: lineO,
      });
    let col = "";
    for (const tok of tokens) {
      ops.push({
        type: "text",
        x: e.x + gutter + measure(col, mono, CODE_SPACING),
        y,
        text: tok.text,
        font: mono,
        align: "left",
        letterSpacing: CODE_SPACING,
        color: tint[tok.kind],
        opacity: lineO,
      });
      col += tok.text;
    }
  });
  return ops;
}

/** A diagram: each node's box draws on and its label fades in from its own time; each arrow grows from its own. */
function diagramOps(e: Extract<TimedElement, { type: "diagram" }>, t: number, o: number): DrawOp[] {
  const theme = activeTheme();
  const ops: DrawOp[] = [];
  for (const edge of e.edges) {
    if (t < edge.t0) continue;
    const color = edge.color ? colorOf(edge.color) : theme.muted;
    ops.push(...arrowOps(edge.points, color, o, clamp01((t - edge.t0) / GROW), edge.dashed, edge.label));
  }
  for (const n of e.nodes) {
    if (t < n.t0) continue;
    const no = Math.min(o, clamp01((t - n.t0) / FADE));
    ops.push(...outlineOps(n.x, n.y, n.w, n.h, colorOf(n.color ?? "ink"), no, clamp01((t - n.t0) / GROW)));
    const twoLines = n.sub !== undefined;
    const cy = n.y + n.h / 2;
    // As large as the node allows (validation guarantees the smallest size fits), the second line in proportion.
    const size = labelSizeFor(n.label, n) ?? NODE_LABEL_SIZE;
    const subSize = Math.max(32, Math.round(size * 0.78));
    ops.push({
      type: "text",
      x: n.x + n.w / 2,
      y: twoLines ? cy - size * 0.15 : cy + size * 0.35,
      text: n.label,
      font: smallCaps(size),
      letterSpacing: 3,
      align: "center",
      color: theme.ink,
      opacity: no,
    });
    if (n.sub)
      ops.push({
        type: "text",
        x: n.x + n.w / 2,
        y: cy + size * 0.35 + subSize,
        text: n.sub,
        font: regular(subSize),
        align: "center",
        color: theme.muted,
        opacity: no,
      });
  }
  return ops;
}

function drawElement(e: TimedElement, t: number, o: number, key: (pane: number) => string): DrawOp[] {
  const ops: DrawOp[] = [];
  const theme = activeTheme();
  const text = (x: number, y: number, s: string, size: number, color: string, extra: Partial<DrawOp> = {}) =>
    ops.push({
      type: "text",
      x,
      y,
      text: s,
      font: `${size}px ${theme.serif}`,
      color,
      opacity: o,
      align: "left",
      ...extra,
    } as DrawOp);

  switch (e.type) {
    case "text": {
      if (e.text === "✓") {
        // The serif has no check glyph, so the mark is two chalk strokes.
        const s = e.size;
        const pts: [number, number][] = [
          [e.x, e.y - 0.38 * s],
          [e.x + 0.2 * s, e.y - 0.08 * s],
          [e.x + 0.58 * s, e.y - 0.72 * s],
        ];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1]!,
            b = pts[i]!;
          ops.push({
            type: "line",
            x1: a[0],
            y1: a[1],
            x2: b[0],
            y2: b[1],
            color: colorOf(e.color),
            opacity: o,
            width: 4,
          });
        }
        break;
      }
      const align = e.align ?? "left";
      const font = e.weight === "bold" ? `500 ${e.size}px ${theme.serif}` : regular(e.size);
      wrap(e.text, font, e.maxWidth).forEach((l, i) =>
        text(e.x, e.y + i * e.size * 1.3, l, e.size, colorOf(e.color), { align, font }),
      );
      break;
    }
    case "box": {
      ops.push(...outlineOps(e.x, e.y, e.w, e.h, colorOf(e.color), o, clamp01((t - e.t0) / GROW)));
      if (e.title) text(e.x + 24, e.y + 60, e.title, 40, theme.ink, { font: smallCaps(40), letterSpacing: 3 });
      if (e.sub) text(e.x + 24, e.y + 114, e.sub, 36, theme.muted);
      break;
    }
    case "pill": {
      const w = measure(e.text, smallCaps(36), 2.8) + 56;
      ops.push({ type: "rect", x: e.x, y: e.y, w, h: 64, color: colorOf(e.color), opacity: o, width: HAIR });
      text(e.x + 28, e.y + 44, e.text, 36, colorOf(e.color), { font: smallCaps(36), letterSpacing: 2.8 });
      break;
    }
    case "arrow": {
      ops.push(...arrowOps(e.points, colorOf(e.color), o, clamp01((t - e.t0) / GROW), e.dashed, e.label));
      break;
    }
    case "code": {
      ops.push(...codeOps(e, t, o));
      break;
    }
    case "diagram": {
      ops.push(...diagramOps(e, t, o));
      break;
    }
    case "clip": {
      const rects = paneRects(e);
      e.panes.forEach((p, j) => {
        const r = rects[j];
        if (!r) return;
        ops.push({ type: "video", key: key(j), color: theme.rule, opacity: o, ...viewRects(cameraAt(p, r, t), p, r) });
        // A web recording's address stays pinned to the pane's top while the camera zooms: the source is always named.
        if (p.url) {
          const { x, y, w } = r;
          const h = URL_BAR_H;
          ops.push({
            type: "poly",
            points: [
              [x, y],
              [x + w, y],
              [x + w, y + h],
              [x, y + h],
            ],
            color: theme.bg,
            opacity: o,
          });
          ops.push({
            type: "line",
            x1: x,
            y1: y + h,
            x2: x + w,
            y2: y + h,
            color: theme.rule,
            opacity: o,
            width: HAIR,
          });
          const font = `${URL_BAR_SIZE}px ${theme.mono}`;
          text(
            x + 18,
            y + h / 2 + URL_BAR_SIZE * 0.36,
            ellipsize(displayUrl(p.url), w - 36, (s) => measure(s, font, 0)),
            URL_BAR_SIZE,
            theme.muted,
            { font },
          );
        }
        ops.push({ type: "rect", ...r, color: theme.muted, opacity: o, width: HAIR });
      });
      if (e.credit) {
        const box = clipBox(e);
        const font = smallCaps(CREDIT_SIZE);
        wrapWords(e.credit, box.w, (s) => measure(s, font, CREDIT_SPACING))
          .slice(0, 2)
          .forEach((l, i) =>
            text(box.x, box.y + box.h + CREDIT_TOP + i * CREDIT_LINE, l, CREDIT_SIZE, theme.muted, {
              font,
              letterSpacing: CREDIT_SPACING,
            }),
          );
      }
      break;
    }
    case "photo": {
      const r = { x: e.x, y: e.y, w: e.w, h: e.h };
      ops.push({
        type: "image",
        key: e.webp,
        color: theme.rule,
        opacity: o,
        ...viewRects(cameraAt(e, r, t, true), e, r),
      });
      ops.push({ type: "rect", ...r, color: theme.muted, opacity: o, width: HAIR });
      // The credit is part of the photo: it shows whenever the photo does (CC BY / BY-SA).
      const font = smallCaps(CREDIT_SIZE);
      wrapWords(e.credit, e.w, (s) => measure(s, font, CREDIT_SPACING)).forEach((l, i) =>
        text(e.x, e.y + e.h + CREDIT_TOP + i * CREDIT_LINE, l, CREDIT_SIZE, theme.muted, {
          font,
          letterSpacing: CREDIT_SPACING,
        }),
      );
      break;
    }
  }
  return ops;
}

/** Everything visible at time `t` (seconds). `level` is voice loudness, 0-1; `speaking` is false while narration is paused. Pure. */
export function frameAt(part: TimedPart, t: number, level: number, speaking = true): DrawOp[] {
  const ops: DrawOp[] = presence(level, part, t, speaking);
  part.elements.forEach((e, i) => {
    // An element that lasts to the end holds there, so a closing pause question stays readable (#39).
    const o = opacityOf(e, t, e.t1 >= part.durationSec - 1e-3);
    if (o > 0) ops.push(...drawElement(e, t, o, (j) => clipKey(part.n, i, j)));
  });
  ops.push(...captionOps(part, t, measure));
  return ops;
}

export type ClipPlayback = { key: string; pane: TimedClipPane; time: number; visible: boolean };

/** Every recording pane of the part with the clip time it should show at part time `t`. Pure. */
export function clipPlayback(part: TimedPart, t: number): ClipPlayback[] {
  const out: ClipPlayback[] = [];
  part.elements.forEach((e, i) => {
    if (e.type !== "clip") return;
    const visible = opacityOf(e, t) > 0;
    e.panes.forEach((pane, j) =>
      out.push({ key: clipKey(part.n, i, j), pane, time: clipTime(pane, e.t0, t), visible }),
    );
  });
  return out;
}
