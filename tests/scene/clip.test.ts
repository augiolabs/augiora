import { afterEach, describe, expect, it, vi } from "vitest";
import { ClipMedia } from "../../src/player/clips";
import { URL_BAR_H, clipPlayback, frameAt, type DrawOp } from "../../src/render/frame";
import { paint } from "../../src/render/paint";
import { MONOGRAM_BOX } from "../../src/render/monogram";
import { THEME } from "../../src/render/theme";
import {
  CLIP_BOX,
  CAMERA_MOVE,
  EVENT_PAD,
  MIN_PHONE_TEXT_PX,
  baseCamera,
  cameraAt,
  clipTime,
  displayUrl,
  ellipsize,
  keyCamera,
  paneRects,
  phoneTextPx,
  resolveCameraRect,
  viewRects,
  webCredit,
  type ClipLibrary,
} from "../../src/scene/clip";
import { CREDIT_BAND } from "../../src/scene/photo";
import { compilePart } from "../../src/scene/compile";
import type { AuthoredPart, TimedClipPane, TimedElement, TimedPart } from "../../src/scene/types";
import { SAFE, clipLegibility, clipWarnings, validatePart } from "../../src/scene/validate";
import { FakeTts } from "../../src/tts/fake";

const SRC = { width: 1600, height: 1000 };
const PANEL = { x: 60, y: 180, w: 960, h: 600 };
const key = (t0: number, rect: [number, number, number, number], zoom?: number) => ({
  at: "k",
  t0,
  rect,
  ...(zoom ? { zoom } : {}),
});

describe("pane layout", () => {
  it("the default frame is the safe area, above the monogram (and the caption band beside it)", () => {
    expect(CLIP_BOX.y + CLIP_BOX.h).toBe(SAFE.y1);
    expect(CLIP_BOX.y).toBe(SAFE.y0);
    expect(CLIP_BOX.y + CLIP_BOX.h).toBeLessThanOrEqual(MONOGRAM_BOX.y0);
  });

  it("single fills the safe area; stacked splits it 40/60 with a gap", () => {
    expect(paneRects({ layout: "single" })).toEqual([{ x: 60, y: 60, w: 960, h: 1500 }]);
    const [top, bottom] = paneRects({ layout: "stacked" });
    expect(top!.h / (top!.h + bottom!.h)).toBeCloseTo(0.4, 2);
    expect(bottom!.y + bottom!.h).toBe(1560);
    expect(bottom!.y - (top!.y + top!.h)).toBe(24);
  });
});

describe("camera", () => {
  it("shows the whole recording before any keyframe", () => {
    const cam = cameraAt({ ...SRC, camera: [key(5, [0, 0, 400, 250])] }, PANEL, 1);
    expect(cam).toEqual(baseCamera(SRC, PANEL));
    expect(cam.s).toBeCloseTo(0.6); // 960 / 1600
  });

  it("eases to a keyframe's rect over CAMERA_MOVE and then holds it", () => {
    const pane = { ...SRC, camera: [key(2, [800, 500, 400, 250])] };
    const target = keyCamera(pane.camera[0]!, SRC, PANEL);
    const base = baseCamera(SRC, PANEL);
    expect(cameraAt(pane, PANEL, 2)).toEqual(base);
    const mid = cameraAt(pane, PANEL, 2 + CAMERA_MOVE / 2);
    expect(mid.s).toBeGreaterThan(base.s);
    expect(mid.s).toBeLessThan(target.s);
    expect(cameraAt(pane, PANEL, 2 + CAMERA_MOVE)).toEqual(target);
    expect(cameraAt(pane, PANEL, 9)).toEqual(target);
    // eased: slower at the start than linear
    const early = cameraAt(pane, PANEL, 2 + CAMERA_MOVE * 0.1);
    expect(early.cx - base.cx).toBeLessThan((target.cx - base.cx) * 0.1);
  });

  it("a second keyframe starts from where the first move had got to", () => {
    const pane = { ...SRC, camera: [key(1, [0, 0, 400, 250]), key(1.3, [1200, 750, 400, 250])] };
    const at = cameraAt(pane, PANEL, 1.3);
    const first = cameraAt({ ...SRC, camera: [pane.camera[0]!] }, PANEL, 1.3);
    expect(at.cx).toBeCloseTo(first.cx);
    expect(at.s).toBeCloseTo(first.s);
  });

  it("fits the rect with a margin, or uses zoom times the whole-recording scale", () => {
    const fit = keyCamera({ rect: [100, 100, 480, 300] }, SRC, PANEL);
    expect(fit.s).toBeCloseTo(2 * 0.94);
    expect([fit.cx, fit.cy]).toEqual([340, 250]);
    expect(keyCamera({ rect: [100, 100, 480, 300], zoom: 3 }, SRC, PANEL).s).toBeCloseTo(0.6 * 3);
    // never zooms out past the whole recording
    expect(keyCamera({ rect: [0, 0, 1600, 1000] }, SRC, PANEL).s).toBeCloseTo(0.6);
  });

  it("keeps the view inside the recording and maps it into the pane", () => {
    const v = viewRects({ cx: 0, cy: 0, s: 2 }, SRC, PANEL); // centred on a corner: pushed back inside
    expect([v.sx, v.sy, v.sw, v.sh]).toEqual([0, 0, 480, 300]);
    expect([v.dx, v.dy, v.dw, v.dh]).toEqual([60, 180, 960, 600]);
    const whole = viewRects(baseCamera({ width: 1000, height: 1000 }, PANEL), { width: 1000, height: 1000 }, PANEL);
    expect(whole.sw).toBeCloseTo(1000);
    expect(whole.dw).toBeCloseTo(600); // letterboxed: a square recording in a wide pane
    expect(whole.dx).toBeCloseTo(60 + 180);
  });
});

describe("clip time follows the narration clock", () => {
  const pane = { from: 2, speed: 1.5, duration: 10 };
  it("starts at `from` when the element appears and runs at `speed`", () => {
    expect(clipTime(pane, 4, 3)).toBe(2);
    expect(clipTime(pane, 4, 4)).toBe(2);
    expect(clipTime(pane, 4, 6)).toBe(5);
  });
  it("holds the last frame at the end", () => {
    expect(clipTime(pane, 4, 60)).toBeCloseTo(9.95);
  });
  it("maps a speech pane 1:1 onto part time, ignoring from, speed and when the element appeared", () => {
    const speech = { from: 2, speed: 1.5, duration: 10, speech: true };
    expect(clipTime(speech, 4, 0)).toBe(0);
    expect(clipTime(speech, 4, 3)).toBe(3);
    expect(clipTime(speech, 4, 6)).toBe(6);
    expect(clipTime(speech, 4, 60)).toBeCloseTo(9.95);
  });
});

describe("legibility", () => {
  it("text px on a 390 px phone scale with the camera", () => {
    expect(phoneTextPx(36, { cx: 0, cy: 0, s: 1 })).toBeCloseTo(13);
    expect(phoneTextPx(36, { cx: 0, cy: 0, s: 0.5 })).toBeCloseTo(6.5);
  });
});

const CLIPS: ClipLibrary = {
  term: {
    name: "term",
    kind: "terminal",
    width: 1600,
    height: 900,
    duration: 20,
    fps: 30,
    mp4: "term.mp4",
    poster: "term.jpg",
    fontPx: 36,
  },
  web: {
    name: "web",
    kind: "browser",
    width: 1600,
    height: 1000,
    duration: 20,
    fps: 30,
    mp4: "web.mp4",
    webm: "web.webm",
    poster: "web.jpg",
  },
};

function clipPart(): any {
  return {
    title: "Clips",
    narration: "[open]Here it runs. [zoom]Look at the prompt. [wide]And the page.",
    scenes: [
      {
        at: "open",
        elements: [
          {
            type: "clip",
            at: "s",
            layout: "stacked",
            panes: [
              { src: "term", camera: [{ at: "zoom", rect: [0, 600, 800, 300] }] },
              { src: "web", from: 1, speed: 2, camera: [{ at: "wide", rect: [0, 0, 1600, 1000], zoom: 1 }] },
            ],
          },
        ],
      },
    ],
  };
}

const errorsOf = (input: unknown, clips?: ClipLibrary) => {
  const r = validatePart(input, { clips });
  return r.ok ? [] : r.errors;
};

describe("validatePart: clip", () => {
  it("accepts a stacked clip with camera keyframes", () => {
    expect(errorsOf(clipPart(), CLIPS)).toEqual([]);
  });

  it("rejects clips without the agu's recordings (follow-ups)", () => {
    expect(errorsOf(clipPart()).join()).toContain("follow-ups cannot use them");
  });

  it("names unknown recordings, markers and rects outside the recording", () => {
    const p = clipPart();
    p.scenes[0].elements[0].panes[0].src = "nope";
    p.scenes[0].elements[0].panes[1].camera = [{ at: "later", rect: [1000, 0, 700, 100] }];
    const e = errorsOf(p, CLIPS).join("\n");
    expect(e).toContain('no recording "nope"');
    expect(e).toContain("known: term, web");
    expect(e).toContain('marker "later"');
    expect(e).toContain("outside the 1600x1000 recording");
  });

  it("checks the layout, pane count, frame and options", () => {
    const p = clipPart();
    p.scenes[0].elements[0].layout = "single";
    expect(errorsOf(p, CLIPS).join()).toContain("needs exactly 1 pane");
    const q = clipPart();
    Object.assign(q.scenes[0].elements[0], { y: 1000, h: 800, extra: 1 });
    q.scenes[0].elements[0].panes[1].speed = 10;
    q.scenes[0].elements[0].panes[1].camera[0].rect = [0, 0, 0, 10];
    const e = errorsOf(q, CLIPS).join("\n");
    expect(e).toContain("y + h = 1800 exceeds 1560");
    expect(e).toContain(".extra: unknown field");
    expect(e).toContain("speed: 10 is outside 0.25..4");
    expect(e).toContain("w and h must be positive");
  });

  it("rejects a default frame height below the 200 minimum", () => {
    const p = clipPart();
    p.scenes[0].elements[0].y = 1400;
    expect(errorsOf(p, CLIPS).join()).toContain("below the 200 minimum");
  });

  it("caps camera keyframes per pane at 40", () => {
    const p = clipPart();
    const keys = (n: number) => Array.from({ length: n }, () => ({ at: "zoom", rect: [0, 600, 800, 300] }));
    p.scenes[0].elements[0].panes[0].camera = keys(41);
    expect(errorsOf(p, CLIPS).join()).toContain("at most 40");
    p.scenes[0].elements[0].panes[0].camera = keys(40);
    expect(errorsOf(p, CLIPS)).toEqual([]);
  });
});

describe("clip legibility warnings", () => {
  it("warns when stacked terminal text is too small, with the widest rect that would work", () => {
    const p = clipPart() as AuthoredPart;
    const [l] = clipLegibility(p, CLIPS);
    // stacked top pane 960x590 shows the 1600x900 terminal at 0.6: 36 px text is 7.8 px on a phone
    expect(l!.minPx).toBeCloseTo(7.8, 1);
    expect(l!.maxRectWidth).toBeGreaterThan(1000);
    const w = clipWarnings(p, CLIPS);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain(`under ${MIN_PHONE_TEXT_PX}`);
  });

  it("is quiet when every camera of the terminal pane is zoomed enough", () => {
    const p = clipPart();
    p.scenes[0].elements[0].panes[0].camera = [{ at: "s", rect: [0, 600, 800, 300] }];
    expect(clipWarnings(p, CLIPS)).toEqual([]);
  });

  it("asks for fontPx on a terminal recording without it", () => {
    const lib = { ...CLIPS, term: { ...CLIPS.term!, fontPx: undefined } };
    expect(clipWarnings(clipPart(), lib).join()).toContain("--font-px");
  });
});

describe("compile and render", () => {
  const sources = {
    term: { width: 1600, height: 900, duration: 20, mp4: "/feed/clips/term.mp4", poster: "/feed/clips/term.jpg" },
    web: {
      width: 1600,
      height: 1000,
      duration: 20,
      mp4: "/feed/clips/web.mp4",
      webm: "/feed/clips/web.webm",
      poster: "/feed/clips/web.jpg",
    },
  };

  it("times camera keyframes to markers and carries the sources", async () => {
    const { timed } = await compilePart(clipPart(), new FakeTts(), 1, "", sources);
    const el = timed.elements[0] as Extract<TimedElement, { type: "clip" }>;
    const [term, web] = el.panes;
    expect(term!.mp4).toBe("/feed/clips/term.mp4");
    expect(term!.from).toBe(0);
    expect(term!.speech).toBeUndefined();
    expect(timed.speechClip).toBeUndefined();
    expect(web!.speed).toBe(2);
    expect(term!.camera[0]!.t0).toBeCloseTo("Here it runs. ".length / 15.5);
    expect(web!.camera[0]!.t0).toBeGreaterThan(term!.camera[0]!.t0);
  });

  it("fails the build when a recording has no source", async () => {
    await expect(compilePart(clipPart(), new FakeTts(), 1, "", {})).rejects.toThrow('clip "term"');
  });

  it("emits the effective frame height, credited or not", async () => {
    const p = clipPart();
    p.scenes[0].elements[0].y = 900;
    const { timed } = await compilePart(p, new FakeTts(), 1, "", sources);
    const el = timed.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(el.h).toBe(660);
    const { timed: full } = await compilePart(clipPart(), new FakeTts(), 1, "", sources);
    expect((full.elements[0] as Extract<TimedElement, { type: "clip" }>).h).toBe(1500);
  });

  const pane = (o: Partial<TimedClipPane> = {}): TimedClipPane => ({
    src: "web",
    width: 1600,
    height: 1000,
    duration: 8,
    mp4: "a.mp4",
    poster: "a.jpg",
    from: 0,
    speed: 1,
    camera: [],
    ...o,
  });
  const part = (elements: TimedElement[]): TimedPart => ({
    n: 3,
    title: "t",
    kind: "main",
    audioUrl: "",
    durationSec: 10,
    captions: [],
    pauses: [],
    elements,
  });
  const clipEl: TimedElement = {
    type: "clip",
    at: "s",
    layout: "single",
    panes: [pane({ camera: [key(4, [0, 0, 800, 500])] })],
    t0: 2,
    t1: 9,
  };

  it("draws each pane as a video op inside a hairline frame", () => {
    const ops = frameAt(part([clipEl]), 3, 0);
    const v = ops.find((o): o is Extract<DrawOp, { type: "video" }> => o.type === "video")!;
    expect(v.key).toBe("3/0/0");
    expect(v.dw).toBeCloseTo(960);
    const frame = ops.find((o) => o.type === "rect")!;
    expect(frame).toMatchObject({ x: 60, y: 60, w: 960, h: 1500, color: THEME.muted, width: 2 });
    const zoomed = frameAt(part([clipEl]), 6, 0).find(
      (o): o is Extract<DrawOp, { type: "video" }> => o.type === "video",
    )!;
    expect(zoomed.sw).toBeCloseTo(800 / 0.94);
    expect(frameAt(part([clipEl]), 1, 0).some((o) => o.type === "video")).toBe(false);
  });

  it("paints the pane's picture, or the placeholder colour while there is none", () => {
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) => (k in t ? t[k] : (...a: unknown[]) => void calls.push(`${k}(${a.length})`)),
      set: (t, k: string, v) => ((t[k] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    const ops = frameAt(part([clipEl]), 3, 0).filter((o) => o.type === "video");
    paint(ctx, ops, () => ({}) as CanvasImageSource);
    expect(calls[0]).toBe("drawImage(9)");
    calls.length = 0;
    paint(ctx, ops, () => null);
    expect(calls[0]).toBe("fillRect(4)");
  });

  it("clipPlayback gives each pane its clip time and visibility", () => {
    const at = (t: number) => clipPlayback(part([clipEl]), t)[0]!;
    expect(at(1)).toMatchObject({ key: "3/0/0", visible: false, time: 0 });
    expect(at(5)).toMatchObject({ visible: true, time: 3 });
    expect(at(9.5).visible).toBe(false);
  });
});

describe("ClipMedia.sync", () => {
  type FakeVideo = {
    currentTime: number;
    paused: boolean;
    readyState: number;
    seeking: boolean;
    playbackRate: number;
    muted: boolean;
    playsInline: boolean;
    error: null;
    preload: string;
    play(): Promise<void>;
    pause(): void;
  };
  const videos: FakeVideo[] = [];
  afterEach(() => {
    vi.unstubAllGlobals();
    videos.length = 0;
  });

  function setup(over: Partial<TimedClipPane> = {}, t0 = 1) {
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag !== "video") return { setAttribute() {} };
        const v = {
          currentTime: 0,
          paused: true,
          readyState: 4,
          seeking: false,
          playbackRate: 1,
          muted: false,
          playsInline: false,
          error: null,
          preload: "",
          dataset: {},
          setAttribute() {},
          append() {},
          play() {
            v.paused = false;
            return Promise.resolve();
          },
          pause() {
            v.paused = true;
          },
        };
        videos.push(v as unknown as FakeVideo);
        return v;
      },
    });
    vi.stubGlobal(
      "Image",
      class {
        complete = false;
        naturalWidth = 0;
        src = "";
        crossOrigin = "";
      },
    );
    const media = new ClipMedia({ append() {} } as unknown as HTMLElement);
    const p: TimedPart = {
      n: 1,
      title: "t",
      kind: "main",
      audioUrl: "",
      durationSec: 10,
      captions: [],
      pauses: [],
      elements: [
        { type: "clip", at: "s", layout: "single", panes: [pane({ speed: 2, ...over })], t0, t1: 9 } as TimedElement,
      ],
    };
    media.prepare(p, true);
    return { media, p, v: videos[0]! };
  }
  const pane = (o: Partial<TimedClipPane> = {}): TimedClipPane => ({
    src: "web",
    width: 1600,
    height: 1000,
    duration: 8,
    mp4: "a.mp4",
    poster: "a.jpg",
    from: 0,
    speed: 1,
    camera: [],
    ...o,
  });

  it("plays while the narration plays, at the pane's speed, and pauses with it", () => {
    const { media, p, v } = setup();
    expect(v.preload).toBe("auto");
    media.sync(clipPlayback(p, 2), true);
    expect(v.paused).toBe(false);
    expect(v.playbackRate).toBe(2);
    expect(v.currentTime).toBe(2); // seeked to (2 - 1) * 2
    v.currentTime = 2.1; // small drift while playing is left alone
    media.sync(clipPlayback(p, 2), true);
    expect(v.currentTime).toBe(2.1);
    v.currentTime = 2.25; // still inside the 300 ms screen-recording budget
    media.sync(clipPlayback(p, 2), true);
    expect(v.currentTime).toBe(2.25);
    v.currentTime = 2.4;
    media.sync(clipPlayback(p, 2), true);
    expect(v.currentTime).toBe(2);
    media.sync(clipPlayback(p, 2), false);
    expect(v.paused).toBe(true);
    expect(v.currentTime).toBe(2); // held exactly on the narration's frame
  });

  it("keeps a speech pane muted, at 1x, and within 80 ms of part time", () => {
    const { media, p, v } = setup({ speech: true, speed: 2, from: 3, duration: 10 }, 0);
    expect(v.muted).toBe(true);
    expect(v.playsInline).toBe(true);
    media.sync(clipPlayback(p, 2), true);
    expect(v.paused).toBe(false);
    expect(v.playbackRate).toBe(1);
    expect(v.currentTime).toBe(2); // part time, not from + (t - t0) * speed
    v.currentTime = 2.05; // inside the 80 ms lip-sync budget
    media.sync(clipPlayback(p, 2), true);
    expect(v.currentTime).toBe(2.05);
    v.currentTime = 2.2;
    media.sync(clipPlayback(p, 2), true);
    expect(v.currentTime).toBe(2);
  });

  it("pauses panes that are not visible and holds at the end", () => {
    const { media, p, v } = setup();
    media.sync(clipPlayback(p, 0.5), true);
    expect(v.paused).toBe(true);
    media.sync(clipPlayback(p, 8.9), true); // clip time 15.8 > duration 8: last frame
    expect(v.paused).toBe(true);
    expect(v.currentTime).toBeCloseTo(7.95);
    expect(media.source("1/0/0")).toBe(v);
  });
});

describe("web recordings", () => {
  const PAGE_EVENTS = [
    { label: "opening-hours", t: 5.2, rect: [749, 514, 213, 65] as [number, number, number, number] },
    { label: "edge", t: 6, rect: [1580, 10, 40, 30] as [number, number, number, number] },
    { label: "cursor", t: 1, rect: null },
  ];
  const WEB = {
    url: "https://www.visitvalencia.com/en/central-market",
    site: "visitvalencia.com",
    recorded: "2026-11-01",
    urlBar: 42,
    viewport: "1280x800",
  };
  const LIB: ClipLibrary = {
    ...CLIPS,
    page: {
      name: "page",
      kind: "browser",
      width: 1920,
      height: 1242,
      duration: 9,
      fps: 30,
      mp4: "page.mp4",
      poster: "page.jpg",
      events: PAGE_EVENTS,
      web: WEB,
    },
  };
  const meta = LIB.page!;
  const webPart = (camera: object[], extra: object = {}): any => ({
    title: "Hours",
    narration: "[open]The official page says it. [hours]Monday to Saturday, mornings only.",
    scenes: [
      {
        at: "open",
        elements: [{ type: "clip", at: "s", layout: "single", panes: [{ src: "page", camera }], ...extra }],
      },
    ],
  });

  it("resolves event:<label> to the event box with padding, clamped to the recording", () => {
    expect(resolveCameraRect({ rect: "event:opening-hours" }, meta)).toEqual({
      rect: [749 - EVENT_PAD, 514 - EVENT_PAD, 213 + 2 * EVENT_PAD, 65 + 2 * EVENT_PAD],
    });
    expect(resolveCameraRect({ rect: "event:opening-hours", pad: 0 }, meta)).toEqual({ rect: [749, 514, 213, 65] });
    expect(resolveCameraRect({ rect: "event:edge", pad: 50 }, meta)).toEqual({ rect: [1530, 0, 140, 90] });
    expect(resolveCameraRect({ rect: "event:edge", pad: 400 }, meta)).toEqual({ rect: [1180, 0, 740, 440] });
    expect(resolveCameraRect({ rect: [1, 2, 3, 4] }, meta)).toEqual({ rect: [1, 2, 3, 4] });
    expect(resolveCameraRect({ rect: "event:nope" }, meta)).toEqual({
      error: 'no event "nope" in the recording; known: opening-hours, edge',
    });
    expect(resolveCameraRect({ rect: "event:cursor" }, meta)).toMatchObject({
      error: expect.stringContaining('event "cursor" has no box'),
    });
  });

  it("validates event rects, pad and the credit band under the frame", () => {
    expect(errorsOf(webPart([{ at: "hours", rect: "event:opening-hours", pad: 60 }]), LIB)).toEqual([]);
    const e = errorsOf(
      webPart([
        { at: "hours", rect: "event:closing" },
        { at: "hours", rect: [0, 0, 10, 10], pad: 5 },
        { at: "hours", rect: "hours" },
      ]),
      LIB,
    ).join("\n");
    expect(e).toContain('no event "closing" in the recording; known: opening-hours, edge');
    expect(e).toContain('pad: only applies to rect "event:<label>"');
    expect(e).toContain('or "event:<label>" of a record-web event');
    // A full-height frame leaves no room for the credit line.
    expect(errorsOf(webPart([], { h: 1500 }), LIB).join()).toContain(
      `y + h + the credit band = ${60 + 1500 + CREDIT_BAND} exceeds 1560`,
    );
    // An omitted h at a low y defaults to a negative height without the explicit bound.
    expect(errorsOf(webPart([], { y: 1500 }), LIB).join()).toContain("below the 200 minimum");
  });

  it("compiles event rects to clip px, shortens the default frame and carries URL and credit", async () => {
    const sources = {
      page: {
        width: 1920,
        height: 1242,
        duration: 9,
        mp4: "/feed/clips/page.mp4",
        poster: "/feed/clips/page.jpg",
        url: WEB.url,
        credit: webCredit(WEB),
        events: PAGE_EVENTS,
      },
    };
    const { timed } = await compilePart(
      webPart([{ at: "hours", rect: "event:opening-hours", pad: 0 }]),
      new FakeTts(),
      1,
      "",
      sources,
    );
    const el = timed.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(el.panes[0]!.camera[0]!.rect).toEqual([749, 514, 213, 65]);
    expect("events" in el.panes[0]!).toBe(false);
    expect(el.credit).toBe("Source: visitvalencia.com, page as of 1 Nov 2026");
    expect(el.h).toBe(1500 - CREDIT_BAND);
    await expect(
      compilePart(webPart([{ at: "hours", rect: "event:nope" }]), new FakeTts(), 1, "", sources),
    ).rejects.toThrow('camera at [hours]: no event "nope"');
  });

  it("draws the address pinned over the pane top and the credit under the frame", () => {
    const el: TimedElement = {
      type: "clip",
      at: "s",
      layout: "single",
      h: 1500 - CREDIT_BAND,
      credit: webCredit(WEB),
      t0: 0,
      t1: 9,
      panes: [
        {
          src: "page",
          width: 1920,
          height: 1242,
          duration: 9,
          mp4: "p.mp4",
          poster: "p.jpg",
          from: 0,
          speed: 1,
          url: WEB.url,
          camera: [key(1, [749, 514, 213, 65])],
        },
      ],
    };
    const part: TimedPart = {
      n: 1,
      title: "t",
      kind: "main",
      audioUrl: "",
      durationSec: 10,
      captions: [],
      pauses: [],
      elements: [el],
    };
    const ops = frameAt(part, 5, 0);
    const texts = ops.filter((o): o is Extract<DrawOp, { type: "text" }> => o.type === "text");
    const url = texts.find((o) => o.text.startsWith("www.visitvalencia.com"))!;
    expect(url.text).toBe("www.visitvalencia.com/en/central-market");
    expect(url.font).toContain("IBM Plex Mono");
    expect(url.y).toBeLessThan(60 + URL_BAR_H);
    const bar = ops.find((o) => o.type === "poly")!;
    expect(bar).toMatchObject({
      color: THEME.bg,
      points: [
        [60, 60],
        [1020, 60],
        [1020, 60 + URL_BAR_H],
        [60, 60 + URL_BAR_H],
      ],
    });
    // The bar is drawn after the zoomed video, so it stays on top.
    expect(ops.indexOf(bar)).toBeGreaterThan(ops.findIndex((o) => o.type === "video"));
    const credit = texts.find((o) => o.text.startsWith("Source:"))!;
    expect(credit.y).toBeGreaterThan(60 + 1500 - CREDIT_BAND);
    expect(credit.y).toBeLessThan(1560);
  });

  it("formats the credit date and the shown address", () => {
    expect(webCredit({ site: "mercadocentralvalencia.es", recorded: "2026-03-09" })).toBe(
      "Source: mercadocentralvalencia.es, page as of 9 Mar 2026",
    );
    expect(displayUrl("https://www.mercadocentralvalencia.es/?utm=x#top")).toBe("www.mercadocentralvalencia.es");
    expect(ellipsize("abcdefghij", 5, (s) => s.length)).toBe("abcd…");
    expect(ellipsize("abc", 5, (s) => s.length)).toBe("abc");
  });
});
