import { CLIP_BOX, type Rect } from "./clip";
import type { PhotoCredit, PhotoElement, PhotoSource } from "./types";

/**
 * content/<slug>/photos/<name>.json, written by `npm run photo -- import`. `webp` and `jpg` are file names in that
 * folder. Only free licences are imported (see `licenseVerdict`).
 */
export type PhotoMeta = Omit<PhotoSource, "webp" | "jpg"> & {
  name: string;
  webp: string;
  jpg: string;
  /** The file's title at its source, e.g. "File:Valencia - Ciutat de les Arts.jpg". */
  title: string;
  attributionRequired: boolean;
  /** Date of import (YYYY-MM-DD), when the licence was read. */
  retrieved: string;
};

/** What validation needs about a photo; the content JSON and the feed's library both have it. */
export type PhotoInfo = Pick<PhotoSource, "width" | "height" | "description" | "credit">;
export type PhotoLibrary = Record<string, PhotoInfo>;

// ---- licences -----------------------------------------------------------------------------------

export type LicenseKind = "cc0" | "pd" | "cc-by" | "cc-by-sa";
export type LicenseVerdict = { ok: true; kind: LicenseKind } | { ok: false; reason: string };

/**
 * The allow list: CC0, public domain, CC BY and CC BY-SA (any version, ported or not, so ported names such as
 * "CC BY-SA 2.5 scotland" or "CC BY 3.0 igo" pass). Everything else is refused: NC, ND, fair use, non-free, GFDL-only
 * and unknown or missing licences.
 */
export function licenseVerdict(shortName: string | undefined, nonFree = false): LicenseVerdict {
  const s = (shortName ?? "").replace(/\s+/g, " ").trim();
  if (nonFree) return { ok: false, reason: "the source marks the file as non-free" };
  if (!s) return { ok: false, reason: "no licence stated" };
  if (/\b(NC|ND)\b|non-?commercial|no-?deriv|fair use|non-?free/i.test(s))
    return { ok: false, reason: `${s} is not a free licence (NC, ND or fair use)` };
  if (/^CC0( 1\.0)?( universal)?$/i.test(s)) return { ok: true, kind: "cc0" };
  if (/^(public domain|PD)([- ].*)?$/i.test(s)) return { ok: true, kind: "pd" };
  // The suffix is a ported licence's name: any lowercase word of 2 or more letters, optionally hyphen-joined.
  const cc = /^CC[- ]BY(-SA)?[- ]\d(\.\d)?( [a-z]{2,}(-[a-z]+)*)?$/i.exec(s);
  if (cc) return { ok: true, kind: cc[1] ? "cc-by-sa" : "cc-by" };
  return { ok: false, reason: `${s} is not on the allow list (CC0, public domain, CC BY, CC BY-SA)` };
}

// ---- credit -------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Plain text from an HTML fragment such as Commons' Artist field: tags dropped, entities decoded, one line. */
export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** The line drawn under a photo: "Photo: <author>, <licence>, <source>". */
export function creditLine(c: Pick<PhotoCredit, "author" | "license" | "source">): string {
  return `Photo: ${c.author}, ${c.license}, ${c.source}`;
}

// ---- layout -------------------------------------------------------------------------------------

/** The credit line: small muted caps under the frame, at most two lines. */
export const CREDIT_SIZE = 28;
export const CREDIT_SPACING = 1.5;
export const CREDIT_LINE = 36;
/** Baseline of the first credit line below the frame's bottom edge. */
export const CREDIT_TOP = 40;
export const CREDIT_MAX_LINES = 2;
/** Height reserved under every photo frame for its credit. */
export const CREDIT_BAND = CREDIT_TOP + (CREDIT_MAX_LINES - 1) * CREDIT_LINE + 12;
/** Ken Burns moves may take this long. */
export const MAX_PHOTO_MOVE = 30;

/** Width estimate for small caps with letter spacing (conservative, as validation runs without a canvas). */
export const estimateCreditWidth = (text: string) => text.length * (0.6 * CREDIT_SIZE + CREDIT_SPACING);

/** Width of `text` at `size` px with no canvas: half an em per character. Validation and the renderer's fallback share it. */
export const estimateTextWidth = (text: string, size: number) => text.length * size * 0.5;

/** Words of `text` wrapped to `maxWidth` with `measure`. */
export function wrapWords(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    if (cur && measure(`${cur} ${w}`) > maxWidth) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * The frame on the canvas. With both `w` and `h` given the photo fills that frame (cropped to cover). Otherwise the
 * photo's own shape is fitted into the box from `x`/`y` (default 60, 60) to `w` (default to x 1020) by the space
 * left above the credit band and the bottom band (y 1560), centred horizontally in that box.
 */
export function photoBox(
  el: Pick<PhotoElement, "x" | "y" | "w" | "h">,
  photo: { width: number; height: number },
): Rect {
  const x = el.x ?? CLIP_BOX.x;
  const y = el.y ?? CLIP_BOX.y;
  const bottom = CLIP_BOX.y + CLIP_BOX.h - CREDIT_BAND;
  if (el.w !== undefined && el.h !== undefined) return { x, y, w: el.w, h: el.h };
  const maxW = el.w ?? CLIP_BOX.x + CLIP_BOX.w - x;
  const maxH = el.h ?? bottom - y;
  const s = Math.min(maxW / photo.width, maxH / photo.height);
  const w = Math.round(photo.width * s);
  const h = Math.round(photo.height * s);
  return { x: x + Math.round((maxW - w) / 2), y, w, h };
}
