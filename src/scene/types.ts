export type Color = "ink" | "muted" | "emphasis" | "link";

/** Line height in px that the renderer must use for code elements. */
export const CODE_LINE_HEIGHT = 44;

/** `at`/`until` are marker names from the narration, or the reserved `s` and `end`. */
type Timing = { at: string; until?: string };

export type TextElement = Timing & {
  type: "text";
  x: number;
  y: number;
  text: string;
  size: number;
  color: Color;
  maxWidth?: number;
  align?: "left" | "center" | "right";
};

export type BoxElement = Timing & {
  type: "box";
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  sub?: string;
  color: Color;
};

export type PillElement = Timing & {
  type: "pill";
  x: number;
  y: number;
  text: string;
  color: Color;
};

export type ArrowElement = Timing & {
  type: "arrow";
  points: [number, number][];
  color: Color;
  dashed?: boolean;
  label?: string;
};

export type CodeElement = Timing & {
  type: "code";
  x: number;
  y: number;
  w: number;
  lines: string[];
  highlight?: { at: string; from: number; to: number }[];
};

/**
 * A camera keyframe: from marker `at` the camera eases to frame `rect` ([x, y, w, h] in clip pixels), or with `zoom`
 * centres on it. In a clip, `rect` may also be `"event:<label>"`: the box of that record-web event, grown by `pad`
 * clip pixels (default EVENT_PAD) and kept inside the recording, resolved when the part is validated and compiled.
 */
export type ClipCameraKey = {
  at: string;
  rect: [number, number, number, number] | `event:${string}`;
  zoom?: number;
  pad?: number;
};

/** One screen recording, by its name in content/<slug>/clips/<src>.json. */
export type ClipPane = {
  src: string;
  /** Seconds into the recording where playback starts when the element appears. A speech clip must leave this at 0. */
  from?: number;
  /** Playback speed relative to the narration clock. A speech clip must leave this at 1: its time is the part's time. */
  speed?: number;
  camera?: ClipCameraKey[];
};

/**
 * Screen recordings in a chalk-line frame. `single` shows one pane; `stacked` shows two, the first on top (40 %,
 * usually the terminal) and the second below (60 %, usually the browser). The frame defaults to the whole safe area.
 */
export type ClipElement = Timing & {
  type: "clip";
  layout: "single" | "stacked";
  panes: ClipPane[];
  x?: number;
  y?: number;
  w?: number;
  h?: number;
};

/** A photo camera keyframe; `dur` (seconds) stretches the eased move into a slow Ken Burns drift. */
export type PhotoCameraKey = { at: string; rect: [number, number, number, number]; zoom?: number; dur?: number };

/**
 * A free-licence photo from the agu's library (content/<slug>/photos/<src>.json) in a chalk-line frame, with its
 * credit line always drawn under it. The frame defaults to the photo's shape fitted into the safe area from y 60.
 */
export type PhotoElement = Timing & {
  type: "photo";
  src: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  camera?: PhotoCameraKey[];
};

export type Element = TextElement | BoxElement | PillElement | ArrowElement | CodeElement | ClipElement | PhotoElement;

/** `at` is a marker: a phrase that appears verbatim in the part's narration. */
export type AuthoredScene = { at: string; elements: Element[] };

export type FollowupMeta = {
  question: string;
  research: boolean;
  sources: { title: string; url: string }[];
};

/** The part's sound is this clip's own voice, and `narration` is the transcript of that recording. */
export type PartSpeech = { clip: string };

export type AuthoredPart = {
  title: string;
  narration: string;
  scenes: AuthoredScene[];
  followup?: FollowupMeta;
  /** Set when a talking-head recording, not synthesized narration, is the part's sound. */
  speech?: PartSpeech;
};

export type ValidationResult = { ok: true; part: AuthoredPart } | { ok: false; errors: string[] };

type Times = { t0: number; t1: number };
export type TimedHighlight = { at: string; from: number; to: number; t0: number };
/** A keyframe with its start time and its rect resolved to clip (or photo) pixels. */
export type TimedCameraKey = { at: string; rect: [number, number, number, number]; zoom?: number; t0: number };

/** What the player needs about a recording: its size, length and URLs. */
export type ClipSource = {
  width: number;
  height: number;
  duration: number;
  /** H.264 MP4 (Safari, iOS, Chrome). */
  mp4: string;
  /** VP9 WebM, for browsers without H.264 such as Playwright's Chromium. */
  webm?: string;
  /** A still of the first frame, drawn while the video loads or if it cannot play. */
  poster: string;
  /** Web recordings: the page's URL, which the player keeps in a bar pinned to the pane's top under any camera. */
  url?: string;
  /** Web recordings: the credit line drawn under the frame ("Source: <site>, page as of <date>"). */
  credit?: string;
};
export type TimedClipPane = ClipSource & {
  src: string;
  from: number;
  speed: number;
  camera: TimedCameraKey[];
  /** This pane's recording is the part's speech: clip time equals part time, and the player keeps it in lip sync. */
  speech?: boolean;
};

/** Who made a photo and under which free licence; required on screen and in the feed (CC BY / BY-SA). */
export type PhotoCredit = {
  author: string;
  /** Licence short name as the source states it, e.g. "CC BY-SA 4.0", "CC0", "Public domain". */
  license: string;
  licenseUrl?: string;
  /** The photo's page at its source (the Commons file page). */
  sourceUrl: string;
  /** The site it came from, e.g. "Wikimedia Commons". */
  source: string;
};

/** What the player and the follow-up agent know about a library photo: size, one-line description, URLs, credit. */
export type PhotoSource = {
  width: number;
  height: number;
  description: string;
  /** WebP, the main picture. */
  webp: string;
  /** JPEG fallback for browsers without WebP (iOS before 14). */
  jpg: string;
  credit: PhotoCredit;
};

/** An element with its visible window in seconds; code highlights also carry a start time. */
export type TimedElement = Element extends infer E
  ? E extends CodeElement
    ? Omit<E, "highlight"> & Times & { highlight?: TimedHighlight[] }
    : E extends ClipElement
      ? Omit<E, "panes"> &
          Times & {
            panes: TimedClipPane[];
            /** Credit lines of the web recordings in it, drawn under the frame (the frame is shortened to make room). */
            credit?: string;
          }
      : E extends PhotoElement
        ? Omit<E, "camera" | "x" | "y" | "w" | "h"> &
            Times & {
              /** The resolved frame on the canvas. */
              x: number;
              y: number;
              w: number;
              h: number;
              width: number;
              height: number;
              webp: string;
              jpg: string;
              /** The credit line drawn under the photo. */
              credit: string;
              camera: (TimedCameraKey & { dur?: number })[];
            }
        : E & Times
  : never;

export type TimedPart = {
  n: number;
  title: string;
  kind: "main" | "followup";
  audioUrl: string;
  durationSec: number;
  captions: { text: string; t0: number; t1: number }[];
  pauses: number[];
  elements: TimedElement[];
  followup?: FollowupMeta;
  /** Full credits of the photos the part shows, for the player's credits list. */
  credits?: (PhotoCredit & { photo: string })[];
  /** Set when the part's sound is this clip's own voice, not synthesized narration. */
  speechClip?: string;
};
