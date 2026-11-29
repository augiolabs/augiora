import {
  CLIP_BOX,
  MAX_ZOOM,
  MIN_PHONE_TEXT_PX,
  baseCamera,
  keyCamera,
  maxLegibleRectWidth,
  paneRects,
  phoneTextPx,
  resolveCameraRect,
  type ClipLibrary,
} from "./clip";
import { narrationMarkers, parseNarration } from "./narration";
import {
  CREDIT_BAND,
  CREDIT_MAX_LINES,
  MAX_PHOTO_MOVE,
  creditLine,
  estimateCreditWidth,
  licenseVerdict,
  photoBox,
  wrapWords,
  type PhotoLibrary,
} from "./photo";
import { lintNarration } from "./style";
import { DIAGRAM_BOX, MAX_EDGES, MAX_NODES, NODE_PAD, labelSizeFor, labelWidth, layoutDiagram } from "./diagram";
import { CHAR_WIDTH, MAX_STACK_ITEMS, STACK_BOX, STACK_KINDS, STACK_TEXT, layoutStack } from "./stack";
import { CODE_HEADER, CODE_LINE_HEIGHT, type AuthoredPart, type StackElement, type ValidationResult } from "./types";

export { CODE_HEADER };

export const SAFE = { x0: 60, x1: 1020, y0: 60, y1: 1560 } as const;
export const MAX_CODE_LINE = 40;
/** Smallest text in px that stays readable on a phone. */
export const MIN_TEXT_SIZE = 36;
export const MAX_NARRATION = 1200;
export const MAX_ELEMENTS = 40;
/** Characters of a code panel's file header, and the room it takes above the panel. */
export const MAX_CODE_FILE = 60;
export const CODE_LANGS = ["ts", "js", "json", "sh", "sql", "yaml", "md", "text"] as const;
/** A diagram node's second line, in px. */
const SUB_SIZE = 34;
/** Camera keyframes per clip pane and per photo; the player copies and sorts them every frame, so they stay few. */
export const MAX_CAMERA_KEYS = 40;
const COLORS = ["ink", "muted", "emphasis", "link"];
const ALIGNS = ["left", "center", "right"];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

class Ctx {
  errors: string[] = [];
  err(path: string, msg: string) {
    this.errors.push(`${path}: ${msg}`);
  }

  /** Reject keys that are not in the allowed list. */
  known(o: Obj, path: string, allowed: string[]) {
    for (const k of Object.keys(o)) {
      if (!allowed.includes(k)) this.err(`${path}.${k}`, `unknown field (allowed: ${allowed.join(", ")})`);
    }
  }

  str(o: Obj, key: string, path: string, required = true): string | undefined {
    const v = o[key];
    if (v === undefined) {
      if (required) this.err(`${path}.${key}`, "required string");
      return undefined;
    }
    if (typeof v !== "string" || v.length === 0) {
      this.err(`${path}.${key}`, "must be a non-empty string");
      return undefined;
    }
    return v;
  }

  num(o: Obj, key: string, path: string, min: number, max: number, required = true): number | undefined {
    const v = o[key];
    if (v === undefined) {
      if (required) this.err(`${path}.${key}`, "required number");
      return undefined;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) {
      this.err(`${path}.${key}`, "must be a finite number");
      return undefined;
    }
    if (v < min || v > max) {
      this.err(`${path}.${key}`, `${v} is outside ${min}..${max}`);
      return undefined;
    }
    return v;
  }

  color(o: Obj, path: string) {
    if (!COLORS.includes(o.color as string)) {
      this.err(`${path}.color`, `must be one of ${COLORS.join(", ")}`);
    }
  }

  bool(o: Obj, key: string, path: string, required = false) {
    const v = o[key];
    if (v === undefined) {
      if (required) this.err(`${path}.${key}`, "required boolean");
      return undefined;
    }
    if (typeof v !== "boolean") this.err(`${path}.${key}`, "must be a boolean");
    return v as boolean;
  }
}

export { narrationMarkers };
const RESERVED = ["s", "end"];

/** What compile's reserved `s` and `end` resolve to, statically: this scene's start marker's offset and the next scene's. */
type SceneTimes = { start: number | undefined; end: number | undefined };

/** The markers `parseNarration` defines, with their offsets in the spoken text: the set `compilePart` resolves. */
class Markers {
  constructor(readonly offsets: Record<string, number>) {}
  get names(): string[] {
    return Object.keys(this.offsets);
  }

  /** Validates a marker-name field; reserved names are allowed only when `reserved` is set. */
  check(c: Ctx, o: Obj, key: string, path: string, required: boolean, reserved: boolean) {
    const v = c.str(o, key, path, required);
    if (v === undefined) return;
    if (reserved && RESERVED.includes(v)) return;
    if (!this.names.includes(v)) {
      const known = [...(reserved ? RESERVED : []), ...this.names].join(", ") || "none";
      c.err(`${path}.${key}`, `marker ${JSON.stringify(v)} is not defined in the narration as [${v}]; known: ${known}`);
    }
  }
}

function timing(c: Ctx, m: Markers, o: Obj, path: string, scene: SceneTimes) {
  m.check(c, o, "at", path, true, true);
  m.check(c, o, "until", path, false, true);
  // compilePart resolves at/until to marker offsets and rejects an `until` before `at` only after the paid voice call;
  // the offsets it will compare are already known here, so catch the draft statically.
  const resolve = (name: string): number | undefined =>
    name === "s" ? scene.start : name === "end" ? scene.end : m.offsets[name];
  if (typeof o.at !== "string") return;
  const at = resolve(o.at);
  if (at === undefined) return;
  const until = o.until === undefined ? scene.end : typeof o.until === "string" ? resolve(o.until) : undefined;
  if (until === undefined || until >= at) return;
  const what = o.until === undefined ? "the scene end" : `until ${JSON.stringify(o.until)}`;
  c.err(
    o.until === undefined ? `${path}.at` : `${path}.until`,
    `${what} resolves before at ${JSON.stringify(o.at)} in the narration; pick an earlier at, a later until, or move the element to a later scene`,
  );
}

function elementExtent(c: Ctx, o: Obj, path: string, x: number | undefined, y: number | undefined) {
  const w = o.w;
  const h = o.h;
  if (x !== undefined && typeof w === "number" && x + w > SAFE.x1)
    c.err(`${path}.w`, `x + w = ${x + w} exceeds ${SAFE.x1}`);
  if (y !== undefined && typeof h === "number" && y + h > SAFE.y1)
    c.err(`${path}.h`, `y + h = ${y + h} exceeds ${SAFE.y1}`);
}

function xy(c: Ctx, o: Obj, path: string) {
  const x = c.num(o, "x", path, SAFE.x0, SAFE.x1);
  const y = c.num(o, "y", path, SAFE.y0, SAFE.y1);
  return { x, y };
}

function clip(c: Ctx, m: Markers, v: Obj, path: string, clips: ClipLibrary | undefined) {
  if (!clips)
    return c.err(
      path,
      "clip elements need recordings: content/<slug>/clips for a main thread, or, in a follow-up, the recordings the creator opened to follow-ups (none here)",
    );
  const layout = v.layout;
  if (layout !== "single" && layout !== "stacked") c.err(`${path}.layout`, 'must be "single" or "stacked"');
  const want = layout === "stacked" ? 2 : 1;
  // A web recording carries a credit line under the frame, so its default frame leaves the credit band free.
  const web = Array.isArray(v.panes) && v.panes.some((p) => isObj(p) && typeof p.src === "string" && clips[p.src]?.web);
  const band = web ? CREDIT_BAND : 0;
  const x = c.num(v, "x", path, SAFE.x0, SAFE.x1, false) ?? CLIP_BOX.x;
  const y = c.num(v, "y", path, SAFE.y0, SAFE.y1, false) ?? CLIP_BOX.y;
  const w = c.num(v, "w", path, 200, SAFE.x1 - SAFE.x0, false) ?? CLIP_BOX.w;
  const h = c.num(v, "h", path, 200, SAFE.y1 - SAFE.y0, false) ?? CLIP_BOX.y + CLIP_BOX.h - band - y;
  // An omitted h skips the 200..1500 bound, so a frame placed low can default to a height too small or negative.
  if (h < 200)
    c.err(
      `${path}.h`,
      `the default height from y ${y} is ${h}, below the 200 minimum; set h explicitly or move the frame up`,
    );
  if (x + w > SAFE.x1) c.err(`${path}.w`, `x + w = ${x + w} exceeds ${SAFE.x1}`);
  if (y + h + band > SAFE.y1)
    c.err(
      `${path}.h`,
      web ? `y + h + the credit band = ${y + h + band} exceeds ${SAFE.y1}` : `y + h = ${y + h} exceeds ${SAFE.y1}`,
    );
  if (!Array.isArray(v.panes) || v.panes.length !== want)
    return c.err(`${path}.panes`, `${String(layout)} layout needs exactly ${want} pane(s)`);
  const known = Object.keys(clips).join(", ") || "none";
  v.panes.forEach((p, i) => {
    const pp = `${path}.panes[${i}]`;
    if (!isObj(p)) return c.err(pp, "must be an object");
    c.known(p, pp, ["src", "from", "to", "speed", "camera"]);
    const src = c.str(p, "src", pp);
    const meta = src === undefined ? undefined : clips[src];
    if (src !== undefined && !meta)
      c.err(`${pp}.src`, `no recording ${JSON.stringify(src)} in content/<slug>/clips; known: ${known}`);
    const from = c.num(p, "from", pp, 0, meta ? meta.duration : Infinity, false);
    const to = c.num(p, "to", pp, 0, meta ? meta.duration : Infinity, false);
    if (to !== undefined && to <= (from ?? 0)) c.err(`${pp}.to`, `must be after from (${from ?? 0} s)`);
    c.num(p, "speed", pp, 0.25, 4, false);
    if (p.camera === undefined) return;
    if (!Array.isArray(p.camera)) return c.err(`${pp}.camera`, "must be an array");
    if (p.camera.length > MAX_CAMERA_KEYS)
      c.err(`${pp}.camera`, `${p.camera.length} camera keyframes, at most ${MAX_CAMERA_KEYS}`);
    p.camera.forEach((k, j) => {
      const kp = `${pp}.camera[${j}]`;
      if (!isObj(k)) return c.err(kp, "must be an object");
      c.known(k, kp, ["at", "rect", "zoom", "pad"]);
      m.check(c, k, "at", kp, true, true);
      c.num(k, "zoom", kp, 1, MAX_ZOOM, false);
      c.num(k, "pad", kp, 0, 2000, false);
      const r = k.rect;
      if (typeof r === "string" && r.startsWith("event:")) {
        const res = meta
          ? resolveCameraRect(
              { rect: r as `event:${string}`, pad: typeof k.pad === "number" ? k.pad : undefined },
              meta,
            )
          : undefined;
        if (res && "error" in res) c.err(`${kp}.rect`, res.error);
        return;
      }
      if (k.pad !== undefined) c.err(`${kp}.pad`, 'only applies to rect "event:<label>"');
      if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
        return c.err(
          `${kp}.rect`,
          'must be [x, y, w, h] numbers in clip pixels, or "event:<label>" of a record-web event',
        );
      }
      const [rx, ry, rw, rh] = r as number[] as [number, number, number, number];
      if (rw <= 0 || rh <= 0) return c.err(`${kp}.rect`, "w and h must be positive");
      if (meta && (rx < 0 || ry < 0 || rx + rw > meta.width || ry + rh > meta.height)) {
        c.err(`${kp}.rect`, `[${rx}, ${ry}, ${rw}, ${rh}] is outside the ${meta.width}x${meta.height} recording`);
      }
    });
  });
}

function photo(c: Ctx, m: Markers, v: Obj, path: string, photos: PhotoLibrary | undefined) {
  if (!photos) return c.err(path, "photo elements need the agu's photo library in content/<slug>/photos");
  const src = c.str(v, "src", path);
  const meta = src === undefined ? undefined : photos[src];
  if (src !== undefined && !meta)
    c.err(
      `${path}.src`,
      `no photo ${JSON.stringify(src)} in the agu's library; known: ${Object.keys(photos).join(", ") || "none"}`,
    );
  const x = c.num(v, "x", path, SAFE.x0, SAFE.x1, false);
  const y = c.num(v, "y", path, SAFE.y0, SAFE.y1, false);
  const w = c.num(v, "w", path, 200, SAFE.x1 - SAFE.x0, false);
  const h = c.num(v, "h", path, 150, SAFE.y1 - SAFE.y0 - CREDIT_BAND, false);
  if (meta) {
    const lic = licenseVerdict(meta.credit?.license);
    if (!lic.ok)
      c.err(
        `${path}.src`,
        `photo ${src}: ${lic.reason}; only CC0, public domain, CC BY and CC BY-SA photos may be shown`,
      );
    if (!meta.credit?.author?.trim()) c.err(`${path}.src`, `photo ${src} has no author to credit; fix its JSON`);
    if (!/^https?:\/\//.test(meta.credit?.sourceUrl ?? ""))
      c.err(`${path}.src`, `photo ${src} has no source page URL to credit; fix its JSON`);
    const box = photoBox({ x, y, w, h }, meta);
    if (box.x + box.w > SAFE.x1) c.err(`${path}.w`, `the frame ends at x ${box.x + box.w}, past ${SAFE.x1}`);
    if (box.y + box.h + CREDIT_BAND > SAFE.y1) {
      c.err(
        `${path}.h`,
        `the frame ends at y ${box.y + box.h} and its credit line needs ${CREDIT_BAND} px below it, past ${SAFE.y1}`,
      );
    }
    if (meta.credit?.author) {
      const lines = wrapWords(creditLine(meta.credit), box.w, estimateCreditWidth).length;
      if (lines > CREDIT_MAX_LINES)
        c.err(
          `${path}.w`,
          `the credit line needs ${lines} lines at frame width ${box.w}, at most ${CREDIT_MAX_LINES}; widen the frame`,
        );
    }
  }
  if (v.camera === undefined) return;
  if (!Array.isArray(v.camera)) return c.err(`${path}.camera`, "must be an array");
  if (v.camera.length > MAX_CAMERA_KEYS)
    c.err(`${path}.camera`, `${v.camera.length} camera keyframes, at most ${MAX_CAMERA_KEYS}`);
  v.camera.forEach((k, j) => {
    const kp = `${path}.camera[${j}]`;
    if (!isObj(k)) return c.err(kp, "must be an object");
    c.known(k, kp, ["at", "rect", "zoom", "dur"]);
    m.check(c, k, "at", kp, true, true);
    c.num(k, "zoom", kp, 1, MAX_ZOOM, false);
    c.num(k, "dur", kp, 0.2, MAX_PHOTO_MOVE, false);
    const r = k.rect;
    if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      return c.err(`${kp}.rect`, "must be [x, y, w, h] numbers in photo pixels");
    }
    const [rx, ry, rw, rh] = r as number[] as [number, number, number, number];
    if (rw <= 0 || rh <= 0) return c.err(`${kp}.rect`, "w and h must be positive");
    if (meta && (rx < 0 || ry < 0 || rx + rw > meta.width || ry + rh > meta.height)) {
      c.err(`${kp}.rect`, `[${rx}, ${ry}, ${rw}, ${rh}] is outside the ${meta.width}x${meta.height} photo`);
    }
  });
}

function element(c: Ctx, m: Markers, v: unknown, path: string, opts: ValidateOptions, scene: SceneTimes) {
  const clips = opts.clips;
  if (!isObj(v)) return c.err(path, "must be an object");
  const t = v.type;
  const base = ["type", "at", "until"];
  switch (t) {
    case "text": {
      c.known(v, path, [...base, "x", "y", "text", "size", "color", "maxWidth", "align", "weight"]);
      if (v.weight !== undefined && v.weight !== "regular" && v.weight !== "bold")
        c.err(`${path}.weight`, "must be regular or bold");
      timing(c, m, v, path, scene);
      const { x } = xy(c, v, path);
      const text = c.str(v, "text", path);
      const size = c.num(v, "size", path, MIN_TEXT_SIZE, 200);
      const maxWidth = c.num(v, "maxWidth", path, 1, SAFE.x1 - SAFE.x0, false);
      c.color(v, path);
      if (v.align !== undefined && !ALIGNS.includes(v.align as string))
        c.err(`${path}.align`, `must be one of ${ALIGNS.join(", ")}`);
      if (text !== undefined && size !== undefined && x !== undefined) {
        const limit = maxWidth ?? SAFE.x1 - x;
        // Bold serif runs wider than the regular weight.
        const est = (v.weight === "bold" ? CHAR_WIDTH.bold : CHAR_WIDTH.regular) * size * text.length;
        if (est > limit)
          c.err(
            `${path}.text`,
            `estimated width ${est} exceeds ${limit}; shorten it, reduce size or set a larger maxWidth`,
          );
      }
      return;
    }
    case "box": {
      c.known(v, path, [...base, "x", "y", "w", "h", "title", "sub", "color"]);
      timing(c, m, v, path, scene);
      const { x, y } = xy(c, v, path);
      c.num(v, "w", path, 1, SAFE.x1 - SAFE.x0);
      c.num(v, "h", path, 1, SAFE.y1 - SAFE.y0);
      c.str(v, "title", path, false);
      c.str(v, "sub", path, false);
      c.color(v, path);
      return elementExtent(c, v, path, x, y);
    }
    case "pill": {
      c.known(v, path, [...base, "x", "y", "text", "color"]);
      timing(c, m, v, path, scene);
      xy(c, v, path);
      c.str(v, "text", path);
      c.color(v, path);
      return;
    }
    case "arrow": {
      c.known(v, path, [...base, "points", "color", "dashed", "label"]);
      timing(c, m, v, path, scene);
      c.color(v, path);
      c.bool(v, "dashed", path);
      c.str(v, "label", path, false);
      const pts = v.points;
      if (!Array.isArray(pts) || pts.length < 2) return c.err(`${path}.points`, "needs at least 2 [x, y] points");
      pts.forEach((p, i) => {
        const pp = `${path}.points[${i}]`;
        if (!Array.isArray(p) || p.length !== 2 || p.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
          return c.err(pp, "must be [x, y] numbers");
        }
        const [px, py] = p as [number, number];
        if (px < SAFE.x0 || px > SAFE.x1 || py < SAFE.y0 || py > SAFE.y1) {
          c.err(pp, `[${px}, ${py}] is outside x ${SAFE.x0}..${SAFE.x1}, y ${SAFE.y0}..${SAFE.y1}`);
        }
      });
      return;
    }
    case "code": {
      c.known(v, path, [...base, "x", "y", "w", "lines", "highlight", "file", "start", "lang"]);
      timing(c, m, v, path, scene);
      const { x, y } = xy(c, v, path);
      const file = c.str(v, "file", path, false);
      if (file !== undefined && file.length > MAX_CODE_FILE)
        c.err(`${path}.file`, `${file.length} characters, at most ${MAX_CODE_FILE}`);
      if (file !== undefined && y !== undefined && y - CODE_HEADER < SAFE.y0)
        c.err(
          `${path}.y`,
          `the file header needs ${CODE_HEADER} px above the panel; y must be at least ${SAFE.y0 + CODE_HEADER}`,
        );
      const start = c.num(v, "start", path, 1, 99_999, false);
      if (start !== undefined && !Number.isInteger(start)) c.err(`${path}.start`, "must be a whole line number");
      if (v.lang !== undefined && !(CODE_LANGS as readonly unknown[]).includes(v.lang))
        c.err(`${path}.lang`, `must be one of ${CODE_LANGS.join(", ")}`);
      c.num(v, "w", path, 1, SAFE.x1 - SAFE.x0);
      elementExtent(c, v, path, x, undefined);
      const lines = v.lines;
      if (!Array.isArray(lines) || lines.length === 0) {
        c.err(`${path}.lines`, "needs at least 1 line");
      } else {
        if (y !== undefined && y + lines.length * CODE_LINE_HEIGHT > SAFE.y1) {
          c.err(
            `${path}.lines`,
            `${lines.length} lines of ${CODE_LINE_HEIGHT}px from y ${y} end at ${y + lines.length * CODE_LINE_HEIGHT}, below ${SAFE.y1}`,
          );
        }
        lines.forEach((l, i) => {
          if (typeof l !== "string") c.err(`${path}.lines[${i}]`, "must be a string");
          else if (l.length > MAX_CODE_LINE)
            c.err(`${path}.lines[${i}]`, `${l.length} characters, at most ${MAX_CODE_LINE}`);
        });
      }
      if (v.highlight !== undefined) {
        if (!Array.isArray(v.highlight)) return c.err(`${path}.highlight`, "must be an array");
        const n = Array.isArray(lines) ? lines.length : 0;
        v.highlight.forEach((h, i) => {
          const hp = `${path}.highlight[${i}]`;
          if (!isObj(h)) return c.err(hp, "must be an object");
          c.known(h, hp, ["at", "from", "to"]);
          m.check(c, h, "at", hp, true, true);
          const from = c.num(h, "from", hp, 0, Math.max(n - 1, 0));
          const to = c.num(h, "to", hp, 0, Math.max(n - 1, 0));
          if (from !== undefined && to !== undefined && to < from) c.err(`${hp}.to`, "must be >= from");
        });
      }
      return;
    }
    case "diagram": {
      c.known(v, path, [...base, "nodes", "edges", "x", "y", "w", "h"]);
      timing(c, m, v, path, scene);
      return diagram(c, m, v, path, scene);
    }
    case "stack": {
      c.known(v, path, [...base, "items"]);
      timing(c, m, v, path, scene);
      return stack(c, m, v, path, opts, scene);
    }
    case "clip": {
      c.known(v, path, [...base, "layout", "panes", "x", "y", "w", "h"]);
      timing(c, m, v, path, scene);
      return clip(c, m, v, path, clips);
    }
    case "photo": {
      c.known(v, path, [...base, "src", "x", "y", "w", "h", "camera"]);
      timing(c, m, v, path, scene);
      return photo(c, m, v, path, opts.photos);
    }
    default:
      c.err(
        `${path}.type`,
        `unknown element type ${JSON.stringify(t)}; use text, box, pill, arrow, code, diagram, stack, clip or photo`,
      );
  }
}

/**
 * A stack's items, then its layout: each laid-out text, pill and code element gets the element checks under its item's
 * path, and the column must hold the whole stack.
 */
function stack(c: Ctx, m: Markers, v: Obj, path: string, opts: ValidateOptions, scene: SceneTimes) {
  const items = v.items;
  if (!Array.isArray(items) || items.length === 0) return c.err(`${path}.items`, "needs at least 1 item");
  if (items.length > MAX_STACK_ITEMS)
    return c.err(`${path}.items`, `${items.length} items, at most ${MAX_STACK_ITEMS}`);
  const start = v.at === "s" ? scene.start : typeof v.at === "string" ? m.offsets[v.at] : undefined;
  const fit: number[] = [];
  items.forEach((it, i) => {
    const ip = `${path}.items[${i}]`;
    if (!isObj(it)) return c.err(ip, "must be an object");
    if (!(STACK_KINDS as readonly unknown[]).includes(it.kind))
      return c.err(`${ip}.kind`, `must be one of ${STACK_KINDS.join(", ")}`);
    const before = c.errors.length;
    if (it.kind === "code") {
      c.known(it, ip, ["kind", "at", "lines", "highlight", "file", "start", "lang"]);
      if (!Array.isArray(it.lines) || it.lines.length === 0) c.err(`${ip}.lines`, "needs at least 1 line");
    } else {
      c.known(it, ip, ["kind", "at", "text", "color"]);
      c.str(it, "text", ip);
      if (it.color !== undefined) c.color(it, ip);
    }
    // The marker itself is checked with the laid-out element; here, its order: never before the stack nor after the scene.
    const off = typeof it.at === "string" ? m.offsets[it.at] : undefined;
    if (off !== undefined && start !== undefined && off < start)
      c.err(`${ip}.at`, `marker [${it.at}] comes before its stack's [${v.at}]; an item shows with its stack or later`);
    if (off !== undefined && scene.end !== undefined && off >= scene.end)
      c.err(
        `${ip}.at`,
        `marker [${it.at}] comes after this scene ends, so it would never show; move it to a later scene`,
      );
    if (c.errors.length === before) fit.push(i);
  });
  const layout = layoutStack({ ...(v as StackElement), items: fit.map((i) => items[i]) });
  for (const { item, element: e } of layout.elements) element(c, m, e, `${path}.items[${fit[item]}]`, opts, scene);
  layout.lines.forEach((n, k) => {
    const it = items[fit[k]!] as { kind: keyof typeof STACK_TEXT };
    const style = STACK_TEXT[it.kind];
    if (style && n > style.maxLines)
      c.err(
        `${path}.items[${fit[k]}].text`,
        `${n} lines at ${style.size} px, at most ${style.maxLines}; shorten it or split it into two items`,
      );
  });
  if (fit.length === items.length && layout.height > STACK_BOX.h)
    c.err(
      `${path}.items`,
      `${Math.round(layout.height)} px tall, the column holds ${STACK_BOX.h}; drop an item, shorten the text or show fewer code lines`,
    );
}

/** What a stack expands into counts against MAX_ELEMENTS; a stack too broken to lay out counts its items. */
function stackCount(e: Obj): number {
  try {
    return layoutStack(e as StackElement).elements.length;
  } catch {
    return Array.isArray(e.items) ? e.items.length : 1;
  }
}

const NODE_ID = /^[a-z0-9-]{1,24}$/;

/** A diagram's nodes, edges and region, then the layout: every label must fit the node the layout gives it. */
function diagram(c: Ctx, m: Markers, v: Obj, path: string, scene: SceneTimes) {
  // A node or arrow whose marker comes after its scene ends would never show.
  const afterScene = (o: Obj, p: string) => {
    if (typeof o.at !== "string" || scene.end === undefined) return;
    const off = m.offsets[o.at];
    if (off !== undefined && off >= scene.end)
      c.err(
        `${p}.at`,
        `marker [${o.at}] comes after this scene ends, so it would never show; move it to a later scene`,
      );
  };
  const x = c.num(v, "x", path, SAFE.x0, SAFE.x1 - 300, false);
  const y = c.num(v, "y", path, SAFE.y0, SAFE.y1 - 300, false);
  const w = c.num(v, "w", path, 300, SAFE.x1 - SAFE.x0, false);
  const h = c.num(v, "h", path, 300, SAFE.y1 - SAFE.y0, false);
  elementExtent(c, { w: w ?? DIAGRAM_BOX.w, h: h ?? DIAGRAM_BOX.h }, path, x ?? DIAGRAM_BOX.x, y ?? DIAGRAM_BOX.y);
  if (!Array.isArray(v.nodes) || v.nodes.length === 0) return c.err(`${path}.nodes`, "needs at least 1 node");
  if (v.nodes.length > MAX_NODES) return c.err(`${path}.nodes`, `${v.nodes.length} nodes, at most ${MAX_NODES}`);
  const ids = new Set<string>();
  const nodes: { id: string; label: string; sub?: string }[] = [];
  v.nodes.forEach((n, i) => {
    const np = `${path}.nodes[${i}]`;
    if (!isObj(n)) return c.err(np, "must be an object");
    c.known(n, np, ["id", "label", "sub", "at", "color"]);
    const id = c.str(n, "id", np);
    if (id !== undefined && !NODE_ID.test(id)) c.err(`${np}.id`, "must be 1-24 lowercase letters, digits or hyphens");
    else if (id !== undefined && ids.has(id)) c.err(`${np}.id`, `${JSON.stringify(id)} is used twice`);
    const label = c.str(n, "label", np);
    const sub = c.str(n, "sub", np, false);
    m.check(c, n, "at", np, false, true);
    afterScene(n, np);
    if (n.color !== undefined) c.color(n, np);
    if (id !== undefined && label !== undefined) {
      ids.add(id);
      nodes.push({ id, label, ...(sub !== undefined ? { sub } : {}) });
    }
  });
  if (!Array.isArray(v.edges)) return c.err(`${path}.edges`, "must be an array (it may be empty)");
  if (v.edges.length > MAX_EDGES) return c.err(`${path}.edges`, `${v.edges.length} edges, at most ${MAX_EDGES}`);
  const edges: { from: string; to: string }[] = [];
  v.edges.forEach((e, i) => {
    const ep = `${path}.edges[${i}]`;
    if (!isObj(e)) return c.err(ep, "must be an object");
    c.known(e, ep, ["from", "to", "label", "at", "dashed", "color"]);
    if (e.color !== undefined) c.color(e, ep);
    const from = c.str(e, "from", ep);
    const to = c.str(e, "to", ep);
    for (const [k, id] of [
      ["from", from],
      ["to", to],
    ] as const)
      if (id !== undefined && !ids.has(id))
        c.err(`${ep}.${k}`, `no node ${JSON.stringify(id)}; nodes: ${[...ids].join(", ")}`);
    c.str(e, "label", ep, false);
    m.check(c, e, "at", ep, false, true);
    afterScene(e, ep);
    c.bool(e, "dashed", ep);
    if (from !== undefined && to !== undefined && ids.has(from) && ids.has(to)) edges.push({ from, to });
  });
  if (nodes.length !== v.nodes.length) return;
  const layout = layoutDiagram({
    nodes,
    edges,
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    ...(w !== undefined ? { w } : {}),
    ...(h !== undefined ? { h } : {}),
  });
  layout.nodes.forEach((box) => {
    const n = nodes.find((x) => x.id === box.id)!;
    const need = labelWidth(n.label) + 2 * NODE_PAD;
    if (labelSizeFor(n.label, box) === null)
      c.err(
        `${path}.nodes[${nodes.indexOf(n)}].label`,
        `about ${need} px wide, but its node is ${box.w} px; shorten it, or put fewer nodes in one layer`,
      );
    if (n.sub !== undefined && 0.5 * SUB_SIZE * n.sub.length > box.w - 2 * NODE_PAD)
      c.err(`${path}.nodes[${nodes.indexOf(n)}].sub`, `too long for its ${box.w} px node; keep it to a few words`);
  });
}

function followup(c: Ctx, v: unknown) {
  const p = "followup";
  if (!isObj(v)) return c.err(p, "must be an object");
  c.known(v, p, ["question", "research", "sources"]);
  c.str(v, "question", p);
  const research = c.bool(v, "research", p, true);
  if (!Array.isArray(v.sources)) return c.err(`${p}.sources`, "must be an array");
  if (research === true && v.sources.length === 0)
    c.err(`${p}.sources`, "research is true, so at least one source is required");
  v.sources.forEach((s, i) => {
    const sp = `${p}.sources[${i}]`;
    if (!isObj(s)) return c.err(sp, "must be an object");
    c.known(s, sp, ["title", "url"]);
    c.str(s, "title", sp);
    const url = c.str(s, "url", sp);
    if (url !== undefined) {
      let proto = "";
      try {
        proto = new URL(url).protocol;
      } catch {
        // falls through to the error below
      }
      if (proto !== "http:" && proto !== "https:") c.err(`${sp}.url`, "must be an absolute http: or https: url");
    }
  });
}

export type ValidateOptions = {
  /** The agu's recordings (content/<slug>/clips). Without them a clip element is an error, as in follow-ups. */
  clips?: ClipLibrary;
  /** The agu's photo library (content/<slug>/photos, or the feed's library in follow-ups). Without it a photo element is an error. */
  photos?: PhotoLibrary;
};

export function validatePart(input: unknown, opts: ValidateOptions = {}): ValidationResult {
  const c = new Ctx();
  if (!isObj(input)) return { ok: false, errors: ["part: must be an object"] };
  c.known(input, "part", ["title", "narration", "scenes", "followup"]);
  c.str(input, "title", "part");
  const narration = c.str(input, "narration", "part");
  if (narration !== undefined && narration.length > MAX_NARRATION) {
    c.err("narration", `${narration.length} characters, at most ${MAX_NARRATION}`);
  }
  if (narration !== undefined) for (const e of lintNarration(narration)) c.err("narration", e);
  // Compile resolves only the markers parseNarration defines — a [name] inside a caption is caption text — with their
  // offsets in the spoken text; validate must judge drafts by that same set and order, before the paid voice call.
  const parsed = narration === undefined ? undefined : parseNarration(narration);
  // Like parseNarration's own record, no inherited keys, so marker lookups cannot hit Object.prototype names.
  const markers: Record<string, number> = parsed?.markers ?? Object.create(null);
  const m = new Markers(markers);
  const raw = narration === undefined ? [] : narrationMarkers(narration);
  const seen = new Set<string>();
  for (const n of raw) {
    if (seen.has(n)) c.err("narration", `marker [${n}] appears more than once`);
    seen.add(n);
  }
  for (const r of RESERVED) {
    if (raw.includes(r)) c.err("narration", `[${r}] is a reserved marker name and cannot be used in the narration`);
  }
  let total = 0;
  if (!Array.isArray(input.scenes) || input.scenes.length === 0) {
    c.err("scenes", "needs at least 1 scene");
  } else {
    const scenes = input.scenes;
    let prev: { at: string; off: number } | undefined;
    scenes.forEach((s, i) => {
      const sp = `scenes[${i}]`;
      if (!isObj(s)) return c.err(sp, "must be an object");
      c.known(s, sp, ["at", "elements"]);
      m.check(c, s, "at", sp, true, false);
      const at = typeof s.at === "string" ? s.at : undefined;
      const start = at === undefined ? undefined : markers[at];
      // compilePart rejects a scene whose marker comes before the previous scene's; catch it here, statically.
      if (at !== undefined && start !== undefined) {
        if (prev && start < prev.off) {
          c.err(
            `${sp}.at`,
            `marker [${at}] comes before scene ${i - 1}'s marker [${prev.at}] in the narration; scenes must follow narration order`,
          );
        }
        prev = { at, off: start };
      }
      // Compile's scene end: the next scene's marker, or the end of the audio for the last scene.
      const next = scenes[i + 1];
      const end =
        next === undefined ? Infinity : isObj(next) && typeof next.at === "string" ? markers[next.at] : undefined;
      if (!Array.isArray(s.elements)) return c.err(`${sp}.elements`, "must be an array");
      // A diagram's nodes and arrows, and what a stack lays out, count as elements: they are what the player draws.
      total += s.elements.reduce(
        (n: number, e) =>
          n +
          (isObj(e) && e.type === "diagram" && Array.isArray(e.nodes)
            ? e.nodes.length + (Array.isArray(e.edges) ? e.edges.length : 0)
            : isObj(e) && e.type === "stack"
              ? stackCount(e)
              : 1),
        0,
      );
      const alone = s.elements.length === 1;
      s.elements.forEach((e, j) => {
        if (isObj(e) && e.type === "stack" && !alone)
          c.err(`${sp}.elements[${j}]`, "a stack fills its scene's board; put other elements in another scene");
        element(c, m, e, `${sp}.elements[${j}]`, opts, { start, end });
      });
    });
  }
  if (total > MAX_ELEMENTS) c.err("scenes", `${total} elements in the part, at most ${MAX_ELEMENTS}`);
  if (input.followup !== undefined) followup(c, input.followup);
  // A wrapped stack item checks each of its lines, so the same error can come more than once.
  return c.errors.length ? { ok: false, errors: [...new Set(c.errors)] } : { ok: true, part: input as AuthoredPart };
}

export type PaneLegibility = { path: string; src: string; minPx: number; maxRectWidth: number };

/**
 * Terminal text height on a 390 px phone for every terminal pane of a valid part, at the smallest camera it shows
 * (the whole-recording view counts unless a keyframe starts with the element). Panes without `fontPx` are skipped.
 */
export function clipLegibility(part: AuthoredPart, clips: ClipLibrary): PaneLegibility[] {
  const out: PaneLegibility[] = [];
  part.scenes.forEach((s, i) =>
    s.elements.forEach((e, j) => {
      if (e.type !== "clip") return;
      const rects = paneRects(e);
      e.panes.forEach((p, k) => {
        const meta = clips[p.src];
        const panel = rects[k];
        if (!meta || meta.kind !== "terminal" || !meta.fontPx || !panel) return;
        const keys = p.camera ?? [];
        const cams = keys.flatMap((key) => {
          const r = resolveCameraRect(key, meta);
          return "rect" in r ? [keyCamera({ rect: r.rect, zoom: key.zoom }, meta, panel)] : [];
        });
        if (!keys.some((key) => key.at === e.at || key.at === "s")) cams.push(baseCamera(meta, panel));
        const minPx = Math.min(...cams.map((cam) => phoneTextPx(meta.fontPx!, cam)));
        out.push({
          path: `scenes[${i}].elements[${j}].panes[${k}]`,
          src: p.src,
          minPx: Math.round(minPx * 10) / 10,
          maxRectWidth: maxLegibleRectWidth(meta.fontPx, panel),
        });
      });
    }),
  );
  return out;
}

/** Warnings, not errors: terminal text under MIN_PHONE_TEXT_PX, or a terminal recording without `fontPx`. */
export function clipWarnings(part: AuthoredPart, clips: ClipLibrary): string[] {
  const out: string[] = [];
  const used = new Set(
    part.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "clip" ? e.panes.map((p) => p.src) : []))),
  );
  for (const src of used) {
    const meta = clips[src];
    if (meta?.kind === "terminal" && !meta.fontPx)
      out.push(`clip ${src}: terminal recording without fontPx, so legibility is unchecked; re-import with --font-px`);
  }
  for (const l of clipLegibility(part, clips)) {
    if (l.minPx < MIN_PHONE_TEXT_PX) {
      out.push(
        `${l.path} (${l.src}): terminal text is ${l.minPx} px tall on a 390 px phone, under ${MIN_PHONE_TEXT_PX}; frame a rect at most ${l.maxRectWidth} px wide, or give the terminal its own scene instead of stacking`,
      );
    }
  }
  return out;
}
