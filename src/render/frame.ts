import { cameraAt, clipBox, clipTime, displayUrl, ellipsize, paneRects, viewRects } from "../scene/clip";
import { CREDIT_LINE, CREDIT_SIZE, CREDIT_SPACING, CREDIT_TOP, wrapWords } from "../scene/photo";
import { CODE_LINE_HEIGHT, type TimedClipPane, type TimedElement, type TimedPart } from "../scene/types";
import { captionOps } from "./captions";
import { presence } from "./monogram";
import { activeTheme, colorOf } from "./theme";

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

function opacityOf(e: { t0: number; t1: number }, t: number): number {
  if (t < e.t0 || t >= e.t1) return 0;
  return Math.round(Math.min(clamp01((t - e.t0) / FADE), clamp01((e.t1 - t) / FADE)) * 1e6) / 1e6;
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

function drawElement(e: TimedElement, t: number, o: number, key: (pane: number) => string): DrawOp[] {
  const ops: DrawOp[] = [];
  const text = (x: number, y: number, s: string, size: number, color: string, extra: Partial<DrawOp> = {}) =>
    ops.push({
      type: "text",
      x,
      y,
      text: s,
      font: `${size}px ${activeTheme().serif}`,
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
      wrap(e.text, regular(e.size), e.maxWidth).forEach((l, i) =>
        text(e.x, e.y + i * e.size * 1.3, l, e.size, colorOf(e.color), { align }),
      );
      break;
    }
    case "box": {
      ops.push({ type: "rect", x: e.x, y: e.y, w: e.w, h: e.h, color: colorOf(e.color), opacity: o, width: HAIR });
      text(e.x + 24, e.y + 60, e.title, 40, activeTheme().ink, { font: smallCaps(40), letterSpacing: 3 });
      if (e.sub) text(e.x + 24, e.y + 114, e.sub, 36, activeTheme().muted);
      break;
    }
    case "pill": {
      const w = measure(e.text, smallCaps(36), 2.8) + 56;
      ops.push({ type: "rect", x: e.x, y: e.y, w, h: 64, color: colorOf(e.color), opacity: o, width: HAIR });
      text(e.x + 28, e.y + 44, e.text, 36, colorOf(e.color), { font: smallCaps(36), letterSpacing: 2.8 });
      break;
    }
    case "arrow": {
      const color = colorOf(e.color);
      const pts = e.points;
      const segs = pts
        .slice(1)
        .map((p, i) => ({ a: pts[i]!, b: p, len: Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]) }));
      const total = segs.reduce((s, g) => s + g.len, 0);
      let left = total * clamp01((t - e.t0) / GROW);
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
          opacity: o,
          width: HAIR,
          ...(e.dashed ? { dash: [10, 10] } : {}),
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
            opacity: o,
            width: HAIR,
          });
        }
      }
      if (e.label && pts.length >= 2) {
        const mid = segs.length ? segs[Math.floor(segs.length / 2)]! : undefined;
        if (mid) {
          const lx = (mid.a[0] + mid.b[0]) / 2;
          const ly = (mid.a[1] + mid.b[1]) / 2 - 16;
          text(lx, ly, e.label, 36, activeTheme().muted, { font: smallCaps(36), letterSpacing: 2.5, align: "center" });
        }
      }
      break;
    }
    case "code": {
      const size = 36;
      e.lines.forEach((l, i) =>
        text(e.x, e.y + i * CODE_LINE_HEIGHT + size, l, size, activeTheme().ink, {
          font: `${size}px ${activeTheme().mono}`,
        }),
      );
      for (const h of e.highlight ?? []) {
        if (t < h.t0) continue;
        const y = e.y + (h.to + 1) * CODE_LINE_HEIGHT - 4;
        ops.push({
          type: "line",
          x1: e.x,
          y1: y,
          x2: e.x + e.w,
          y2: y,
          color: activeTheme().emphasis,
          opacity: o,
          width: HAIR,
        });
      }
      break;
    }
    case "clip": {
      const rects = paneRects(e);
      e.panes.forEach((p, j) => {
        const r = rects[j];
        if (!r) return;
        ops.push({
          type: "video",
          key: key(j),
          color: activeTheme().rule,
          opacity: o,
          ...viewRects(cameraAt(p, r, t), p, r),
        });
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
            color: activeTheme().bg,
            opacity: o,
          });
          ops.push({
            type: "line",
            x1: x,
            y1: y + h,
            x2: x + w,
            y2: y + h,
            color: activeTheme().rule,
            opacity: o,
            width: HAIR,
          });
          const font = `${URL_BAR_SIZE}px ${activeTheme().mono}`;
          text(
            x + 18,
            y + h / 2 + URL_BAR_SIZE * 0.36,
            ellipsize(displayUrl(p.url), w - 36, (s) => measure(s, font, 0)),
            URL_BAR_SIZE,
            activeTheme().muted,
            { font },
          );
        }
        ops.push({ type: "rect", ...r, color: activeTheme().muted, opacity: o, width: HAIR });
      });
      if (e.credit) {
        const box = clipBox(e);
        const font = smallCaps(CREDIT_SIZE);
        wrapWords(e.credit, box.w, (s) => measure(s, font, CREDIT_SPACING))
          .slice(0, 2)
          .forEach((l, i) =>
            text(box.x, box.y + box.h + CREDIT_TOP + i * CREDIT_LINE, l, CREDIT_SIZE, activeTheme().muted, {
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
        color: activeTheme().rule,
        opacity: o,
        ...viewRects(cameraAt(e, r, t, true), e, r),
      });
      ops.push({ type: "rect", ...r, color: activeTheme().muted, opacity: o, width: HAIR });
      // The credit is part of the photo: it shows whenever the photo does (CC BY / BY-SA).
      const font = smallCaps(CREDIT_SIZE);
      wrapWords(e.credit, e.w, (s) => measure(s, font, CREDIT_SPACING)).forEach((l, i) =>
        text(e.x, e.y + e.h + CREDIT_TOP + i * CREDIT_LINE, l, CREDIT_SIZE, activeTheme().muted, {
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
    const o = opacityOf(e, t);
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
