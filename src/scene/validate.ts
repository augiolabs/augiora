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
import { narrationMarkers, parseNarration, type ParsedNarration } from "./narration";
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
import { CODE_LINE_HEIGHT, type AuthoredPart, type ValidationResult } from "./types";

export const SAFE = { x0: 60, x1: 1020, y0: 60, y1: 1560 } as const;
export const MAX_CODE_LINE = 40;
/** Smallest text in px that stays readable on a phone. */
export const MIN_TEXT_SIZE = 36;
export const MAX_NARRATION = 1200;
/** A talking-head transcript can run a few minutes. Synthesized narration stays at MAX_NARRATION. */
export const MAX_CLIP_SPEECH_NARRATION = 8000;
export const MAX_ELEMENTS = 40;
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
    return c.err(path, "clip elements need the agu's recordings in content/<slug>/clips; follow-ups cannot use them");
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
    c.known(p, pp, ["src", "from", "speed", "camera"]);
    const src = c.str(p, "src", pp);
    const meta = src === undefined ? undefined : clips[src];
    if (src !== undefined && !meta)
      c.err(`${pp}.src`, `no recording ${JSON.stringify(src)} in content/<slug>/clips; known: ${known}`);
    c.num(p, "from", pp, 0, meta ? meta.duration : Infinity, false);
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
      c.known(v, path, [...base, "x", "y", "text", "size", "color", "maxWidth", "align"]);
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
        const est = 0.5 * size * text.length;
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
      c.str(v, "title", path);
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
      c.known(v, path, [...base, "x", "y", "w", "lines", "highlight"]);
      timing(c, m, v, path, scene);
      const { x, y } = xy(c, v, path);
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
        `unknown element type ${JSON.stringify(t)}; use text, box, pill, arrow, code, clip or photo`,
      );
  }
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

/**
 * A part whose sound is a clip's own voice: one pane, on screen for the whole part, at speed 1 from the start of the
 * recording. The narration is the transcript, so pause markers and voice tags (both are instructions to a TTS voice)
 * are rejected, and the style lint does not apply.
 */
function checkSpeech(c: Ctx, input: Obj, parsed: ParsedNarration | undefined, clips: ClipLibrary | undefined) {
  if (input.speech === undefined) return;
  const p = "speech";
  if (!isObj(input.speech)) return c.err(p, "must be an object with clip");
  c.known(input.speech, p, ["clip"]);
  const name = c.str(input.speech, "clip", p);
  if (input.followup !== undefined) {
    c.err(p, "follow-ups are voiced as synthesized narration and cannot use a clip's audio");
    return;
  }
  if (!clips) {
    c.err(p, "a clip's own audio needs the agu's recordings in content/<slug>/clips; follow-ups cannot use them");
    return;
  }
  const meta = name === undefined ? undefined : clips[name];
  if (name !== undefined && !meta) {
    c.err(`${p}.clip`, `no recording ${JSON.stringify(name)}; known: ${Object.keys(clips).join(", ") || "none"}`);
    return;
  }
  if (meta?.web) {
    c.err(`${p}.clip`, "a web recording quotes a page and cannot be the part's speech");
    return;
  }
  if (meta && meta.audio !== true) {
    c.err(`${p}.clip`, `recording ${JSON.stringify(name)} has no audio track; import it with --audio`);
    return;
  }
  if (parsed && parsed.pauses.length > 0) {
    c.err("narration", "a clip's own audio cannot use [pause] markers; the silences are already in the recording");
  }
  if (parsed && parsed.tags.length > 0) {
    c.err("narration", "a clip's own audio cannot use voice tags; the recording is the voice");
  }
  if (name === undefined || !Array.isArray(input.scenes)) return;
  const hits: { scene: number; el: number; pane: number; element: Obj; sceneObj: Obj }[] = [];
  input.scenes.forEach((s, i) => {
    if (!isObj(s) || !Array.isArray(s.elements)) return;
    s.elements.forEach((e, j) => {
      if (!isObj(e) || e.type !== "clip" || !Array.isArray(e.panes)) return;
      e.panes.forEach((pane, k) => {
        if (isObj(pane) && pane.src === name) hits.push({ scene: i, el: j, pane: k, element: e, sceneObj: s });
      });
    });
  });
  if (hits.length === 0) {
    c.err(`${p}.clip`, `recording ${JSON.stringify(name)} is not on screen; show it for the whole part`);
    return;
  }
  if (hits.length > 1) {
    c.err(`${p}.clip`, `recording ${JSON.stringify(name)} is used ${hits.length} times; a part has one speech source`);
    return;
  }
  const hit = hits[0]!;
  const pane = (hit.element.panes as unknown[])[hit.pane];
  const pp = `scenes[${hit.scene}].elements[${hit.el}].panes[${hit.pane}]`;
  if (isObj(pane) && typeof pane.from === "number" && pane.from !== 0) {
    c.err(`${pp}.from`, "a speech clip starts at 0; its time is the part's time");
  }
  if (isObj(pane) && typeof pane.speed === "number" && pane.speed !== 1) {
    c.err(`${pp}.speed`, "a speech clip plays at speed 1; its time is the part's time");
  }
  if (!parsed) return;
  const markers = parsed.markers;
  const spokenLen = parsed.spoken.length;
  const scenes = input.scenes;
  const sceneAt = typeof hit.sceneObj.at === "string" ? markers[hit.sceneObj.at] : undefined;
  const next = scenes[hit.scene + 1];
  const sceneEnd =
    next === undefined ? spokenLen : isObj(next) && typeof next.at === "string" ? markers[next.at] : undefined;
  const resolve = (marker: string): number | undefined =>
    marker === "s" ? sceneAt : marker === "end" ? sceneEnd : markers[marker];
  const at = typeof hit.element.at === "string" ? resolve(hit.element.at) : undefined;
  const until =
    hit.element.until === undefined
      ? sceneEnd
      : typeof hit.element.until === "string"
        ? resolve(hit.element.until)
        : undefined;
  if (at !== 0) {
    c.err(
      `${p}.clip`,
      "the speech clip starts after the part begins; put its scene marker at the first word and the element at s",
    );
  }
  if (until === undefined || until < spokenLen) {
    c.err(`${p}.clip`, "the speech clip ends before the part does; the face has to stay until the narration ends");
  }
}

export function validatePart(input: unknown, opts: ValidateOptions = {}): ValidationResult {
  const c = new Ctx();
  if (!isObj(input)) return { ok: false, errors: ["part: must be an object"] };
  c.known(input, "part", ["title", "narration", "scenes", "followup", "speech"]);
  c.str(input, "title", "part");
  const narration = c.str(input, "narration", "part");
  // A transcript of a recording can run longer than a synthesized part. The style lint is for a TTS script.
  const cap = input.speech !== undefined ? MAX_CLIP_SPEECH_NARRATION : MAX_NARRATION;
  if (narration !== undefined && narration.length > cap) {
    c.err("narration", `${narration.length} characters, at most ${cap}`);
  }
  if (narration !== undefined && input.speech === undefined) {
    for (const e of lintNarration(narration)) c.err("narration", e);
  }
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
      total += s.elements.length;
      s.elements.forEach((e, j) => element(c, m, e, `${sp}.elements[${j}]`, opts, { start, end }));
    });
  }
  if (total > MAX_ELEMENTS) c.err("scenes", `${total} elements in the part, at most ${MAX_ELEMENTS}`);
  if (input.followup !== undefined) followup(c, input.followup);
  checkSpeech(c, input, parsed, opts.clips);
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, part: input as AuthoredPart };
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
