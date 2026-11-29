import type { ClipCameraKey, ClipElement } from "./types";

type Tuple = [number, number, number, number];
/** A camera target logged while recording (record-web): seconds into the clip and a box in clip pixels. */
export type ClipEvent = { label: string; t: number; rect: Tuple | null };

/** Where a web recording came from (record-web). */
export type WebSource = {
  /** The page shown (main frame URL at the end of the recording). */
  url: string;
  /** Its host without "www.", named in the credit line. */
  site: string;
  /** Day of the recording (YYYY-MM-DD): the page is quoted as of that day. */
  recorded: string;
  /** Height in clip pixels of the URL bar burned in at the top of the recording. */
  urlBar: number;
  viewport: string;
  mobile?: boolean;
};

/** Moments a recording's timeline may list. */
export const MAX_MOMENTS = 100;

/** One stretch of a recording a follow-up may cut to: what happens, and for code the file and lines on screen. */
export type ClipMoment = { from: number; to: number; what: string; file?: string; lines?: string };

/** content/<slug>/clips/<name>.json, written by `npm run clip`. File names are relative to that folder. */
export type ClipMeta = {
  name: string;
  /** `terminal` clips get the phone legibility check; it needs `fontPx`. */
  kind: "terminal" | "browser" | "other";
  width: number;
  height: number;
  duration: number;
  fps: number;
  mp4: string;
  webm?: string;
  poster: string;
  /** Height of one line of terminal text in clip pixels (roughly the font size times the screen scale). */
  fontPx?: number;
  /** Camera targets logged while recording (record-web): seconds into the clip and an element box in clip pixels. */
  events?: ClipEvent[];
  source?: string;
  /** Web recordings (record-web): the quoted page, its site and the day it was recorded. */
  web?: WebSource;
  /** The creator lets follow-ups show this recording, muted under the AI voice. Absent: main thread only. */
  followups?: "silent";
  /** One line on what the recording shows, for the follow-up agent. */
  description?: string;
  /** What happens when, so the follow-up agent can find and cut the moment a reader asks about. */
  timeline?: ClipMoment[];
};

export type ClipLibrary = Record<string, ClipMeta>;

/**
 * A recording a follow-up may show, as the version's feed.json lists it: its media URLs and size, plus what the
 * follow-up agent reads to find a moment (kind, description, timeline) and what validation needs (events, fontPx).
 */
export type FollowupClip = import("./types").ClipSource & {
  kind?: ClipMeta["kind"];
  fontPx?: number;
  events?: ClipEvent[];
  description?: string;
  timeline?: ClipMoment[];
};
export type Rect = { x: number; y: number; w: number; h: number };
/** Centre of the view in clip pixels and `s`, canvas pixels per clip pixel. */
export type Camera = { cx: number; cy: number; s: number };

/** The canvas width (1080) shown on a 390 px wide phone. */
const CANVAS_W = 1080;
export const PHONE_CSS_WIDTH = 390;
/** Smallest terminal text height in CSS px that stays readable on a phone. */
export const MIN_PHONE_TEXT_PX = 11;
/** Default frame: the scene safe area (x 60-1020, y 60-1560), which ends above the caption band and the monogram. */
export const CLIP_BOX: Rect = { x: 60, y: 60, w: 960, h: 1500 };
export const STACK_GAP = 24;
/** Share of a stacked frame's height that the top pane gets. */
export const STACK_TOP = 0.4;
/** Seconds a camera move takes. */
export const CAMERA_MOVE = 0.9;
/** A framed rect keeps this much air around it. */
const FIT_MARGIN = 0.94;
export const MAX_ZOOM = 8;

export function clipBox(el: Pick<ClipElement, "x" | "y" | "w" | "h">): Rect {
  return { x: el.x ?? CLIP_BOX.x, y: el.y ?? CLIP_BOX.y, w: el.w ?? CLIP_BOX.w, h: el.h ?? CLIP_BOX.h };
}

/** Where each pane is drawn on the canvas. */
export function paneRects(el: Pick<ClipElement, "layout" | "x" | "y" | "w" | "h">): Rect[] {
  const b = clipBox(el);
  if (el.layout !== "stacked") return [b];
  const top = Math.round((b.h - STACK_GAP) * STACK_TOP);
  return [
    { x: b.x, y: b.y, w: b.w, h: top },
    { x: b.x, y: b.y + top + STACK_GAP, w: b.w, h: b.h - top - STACK_GAP },
  ];
}

type Size = { width: number; height: number };

/** The whole recording, fitted inside the pane; with `cover` (photos) it fills the pane instead and is cropped. */
export function baseCamera(src: Size, panel: Rect, cover = false): Camera {
  const fit = cover ? Math.max : Math.min;
  return { cx: src.width / 2, cy: src.height / 2, s: fit(panel.w / src.width, panel.h / src.height) };
}

/** The camera a keyframe asks for: `rect` fitted with a margin, or centred at `zoom` × the whole-picture scale. */
export function keyCamera(key: { rect: Tuple; zoom?: number }, src: Size, panel: Rect, cover = false): Camera {
  const base = baseCamera(src, panel, cover);
  const [x, y, w, h] = key.rect;
  const fit = Math.min(panel.w / w, panel.h / h) * FIT_MARGIN;
  const s = key.zoom !== undefined ? base.s * key.zoom : fit;
  return { cx: x + w / 2, cy: y + h / 2, s: Math.min(Math.max(s, base.s), base.s * MAX_ZOOM) };
}

export const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function blend(a: Camera, b: Camera, u: number): Camera {
  return { cx: a.cx + (b.cx - a.cx) * u, cy: a.cy + (b.cy - a.cy) * u, s: a.s * (b.s / a.s) ** u };
}

type TimedKey = { t0: number; rect: Tuple; zoom?: number; dur?: number };

/**
 * The camera at time `t`: it starts on the whole picture and eases to each keyframe from its time, over the key's
 * `dur` (photos, Ken Burns) or CAMERA_MOVE. `cover` fills the pane (photos) instead of fitting it. Pure.
 */
export function cameraAt(src: Size & { camera: TimedKey[] }, panel: Rect, t: number, cover = false): Camera {
  const keys = [...src.camera].sort((a, b) => a.t0 - b.t0);
  let from = baseCamera(src, panel, cover);
  let to = from;
  let start = -Infinity;
  let dur = CAMERA_MOVE;
  const progress = (d: number) => (start === -Infinity ? 1 : ease(clamp01(d / dur)));
  for (const k of keys) {
    if (k.t0 > t) break;
    from = blend(from, to, progress(k.t0 - start));
    to = keyCamera(k, src, panel, cover);
    start = k.t0;
    dur = k.dur ?? CAMERA_MOVE;
  }
  return blend(from, to, progress(t - start));
}

/** Source and destination rects for drawImage: the camera view, kept inside the recording, mapped into the pane. */
export function viewRects(cam: Camera, src: Size, panel: Rect) {
  const sw = panel.w / cam.s;
  const sh = panel.h / cam.s;
  const place = (c: number, span: number, total: number) =>
    span <= total ? Math.min(Math.max(c - span / 2, 0), total - span) : (total - span) / 2;
  const sx = place(cam.cx, sw, src.width);
  const sy = place(cam.cy, sh, src.height);
  const x0 = Math.max(sx, 0);
  const y0 = Math.max(sy, 0);
  const x1 = Math.min(sx + sw, src.width);
  const y1 = Math.min(sy + sh, src.height);
  return {
    sx: x0,
    sy: y0,
    sw: x1 - x0,
    sh: y1 - y0,
    dx: panel.x + (x0 - sx) * cam.s,
    dy: panel.y + (y0 - sy) * cam.s,
    dw: (x1 - x0) * cam.s,
    dh: (y1 - y0) * cam.s,
  };
}

/** Seconds into the recording at part time `t` for an element that appeared at `t0`; holds at `to`, else the last frame. */
export function clipTime(
  pane: { from: number; speed: number; duration: number; to?: number },
  t0: number,
  t: number,
): number {
  const v = pane.from + Math.max(0, t - t0) * pane.speed;
  return Math.min(Math.max(v, 0), Math.max(0, Math.min(pane.to ?? Infinity, pane.duration - 0.05)));
}

/** Height in CSS px of terminal text of `fontPx` clip pixels under `cam`, on a 390 px wide phone. */
export function phoneTextPx(fontPx: number, cam: Camera): number {
  return (fontPx * cam.s * PHONE_CSS_WIDTH) / CANVAS_W;
}

/** The widest rect (clip px) a keyframe may frame in this pane and still show text at MIN_PHONE_TEXT_PX. */
export function maxLegibleRectWidth(fontPx: number, panel: Rect): number {
  const s = (MIN_PHONE_TEXT_PX * CANVAS_W) / PHONE_CSS_WIDTH / fontPx;
  return Math.floor((panel.w / s) * FIT_MARGIN);
}

// ---- web recordings -----------------------------------------------------------------------------

/** Air (clip px) kept around an event's box when a camera keyframe frames `event:<label>`. */
export const EVENT_PAD = 32;
/** A web recording quotes a page: at most this many seconds of it per clip. */
export const WEB_CLIP_MAX_SECONDS = 15;

/**
 * A keyframe's rect in clip pixels: a literal rect as it is, or `event:<label>` as that event's box grown by `pad` and
 * clamped to the recording. Pure; an unknown label or an event without a box is an error naming the known labels.
 */
export function resolveCameraRect(
  key: Pick<ClipCameraKey, "rect" | "pad">,
  meta: { width: number; height: number; events?: ClipEvent[] },
): { rect: Tuple } | { error: string } {
  if (Array.isArray(key.rect)) return { rect: key.rect };
  const label = String(key.rect).replace(/^event:/, "");
  const ev = (meta.events ?? []).find((e) => e.label === label);
  const known =
    (meta.events ?? [])
      .filter((e) => e.rect)
      .map((e) => e.label)
      .join(", ") || "none";
  if (!ev) return { error: `no event ${JSON.stringify(label)} in the recording; known: ${known}` };
  if (!ev.rect) return { error: `event ${JSON.stringify(label)} has no box; known: ${known}` };
  const pad = key.pad ?? EVENT_PAD;
  const [x, y, w, h] = ev.rect;
  const x0 = Math.max(0, x - pad);
  const y0 = Math.max(0, y - pad);
  const x1 = Math.min(meta.width, x + w + pad);
  const y1 = Math.min(meta.height, y + h + pad);
  if (x1 <= x0 || y1 <= y0) return { error: `event ${JSON.stringify(label)} lies outside the recording` };
  return { rect: [Math.round(x0), Math.round(y0), Math.round(x1 - x0), Math.round(y1 - y0)] };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Source: visitvalencia.com, page as of 1 Nov 2026": drawn under a web recording, like a photo credit. */
export function webCredit(web: Pick<WebSource, "site" | "recorded">): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(web.recorded);
  const day = m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : web.recorded;
  return `Source: ${web.site}, page as of ${day}`;
}

/** The address as shown in a URL bar: no scheme, no trailing slash, no query or fragment. */
export function displayUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`.replace(/\/$/, "");
  } catch {
    return url;
  }
}

/** `s` cut to fit `maxWidth` under `measure`, ending in "…" when cut. */
export function ellipsize(s: string, maxWidth: number, measure: (s: string) => number): string {
  if (measure(s) <= maxWidth) return s;
  let n = s.length;
  while (n > 1 && measure(`${s.slice(0, n)}…`) > maxWidth) n--;
  return `${s.slice(0, n)}…`;
}
