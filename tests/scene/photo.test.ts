import { describe, expect, it } from "vitest";
import { frameAt, type DrawOp } from "../../src/render/frame";
import { MONOGRAM_BOX } from "../../src/render/monogram";
import { paint } from "../../src/render/paint";
import { THEME } from "../../src/render/theme";
import { CAMERA_MOVE, baseCamera, cameraAt, keyCamera } from "../../src/scene/clip";
import { compilePart } from "../../src/scene/compile";
import {
  CREDIT_BAND,
  CREDIT_SIZE,
  CREDIT_TOP,
  creditLine,
  licenseVerdict,
  photoBox,
  stripHtml,
  type PhotoLibrary,
} from "../../src/scene/photo";
import type { PhotoSource, TimedElement, TimedPart } from "../../src/scene/types";
import { SAFE, validatePart } from "../../src/scene/validate";
import { FakeTts } from "../../src/tts/fake";

const CREDIT = {
  author: "Diego Delso",
  license: "CC BY-SA 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:X.jpg",
  source: "Wikimedia Commons",
};
const LIB: PhotoLibrary = {
  arts: { width: 2000, height: 1333, description: "City of Arts and Sciences at dusk.", credit: CREDIT },
};
const SOURCES: Record<string, PhotoSource> = {
  arts: { ...LIB.arts!, webp: "/feed/photos/arts.webp", jpg: "/feed/photos/arts.jpg" },
};

describe("licence allow list", () => {
  it.each([
    "CC0",
    "CC0 1.0",
    "Public domain",
    "PD-old",
    "CC BY 2.0",
    "CC BY-SA 4.0",
    "CC BY-SA 3.0 de",
    "cc-by-sa-3.0",
  ])("accepts %s", (l) => {
    expect(licenseVerdict(l).ok).toBe(true);
  });

  it.each(["CC BY-NC 2.0", "CC BY-NC-SA 4.0", "CC BY-ND 4.0", "Fair use", "GFDL", "Copyrighted", "", undefined])(
    "refuses %s",
    (l) => {
      expect(licenseVerdict(l).ok).toBe(false);
    },
  );

  it("names the kind, and refuses a file the source marks non-free whatever its licence says", () => {
    expect(licenseVerdict("CC BY-SA 4.0")).toEqual({ ok: true, kind: "cc-by-sa" });
    expect(licenseVerdict("CC BY 4.0")).toEqual({ ok: true, kind: "cc-by" });
    expect(licenseVerdict("CC BY 4.0", true).ok).toBe(false);
  });

  it.each(["CC BY-SA 2.5 scotland", "CC BY 3.0 igo", "CC BY-SA 3.0 de", "CC BY 2.0 uk"])(
    "accepts the ported licence %s",
    (l) => {
      const v = licenseVerdict(l);
      expect(v.ok).toBe(true);
      if (v.ok) expect(v.kind).toBe(l.startsWith("CC BY-SA") ? "cc-by-sa" : "cc-by");
    },
  );

  it.each(["CC BY-NC-SA 3.0", "CC BY-ND 2.0", "CC BY-SA 4.0 nc", "CC BY 3.0 nd", "CC BY-SA 2.0 uk nc", "GFDL 1.2"])(
    "still refuses %s",
    (l) => {
      expect(licenseVerdict(l).ok).toBe(false);
    },
  );
});

describe("credit", () => {
  it("strips Commons' Artist HTML to one plain line", () => {
    expect(stripHtml('<a href="//commons.wikimedia.org/wiki/User:Diliff" title="User:Diliff">Diliff</a>')).toBe(
      "Diliff",
    );
    expect(stripHtml("<bdi>Jos&eacute;&nbsp;Garc&#237;a</bdi><br/>\n &amp; <span>co</span> &#x2014; x")).toBe(
      "Jos&eacute; García & co — x",
    );
  });

  it("formats the line drawn under a photo", () => {
    expect(creditLine(CREDIT)).toBe("Photo: Diego Delso, CC BY-SA 4.0, Wikimedia Commons");
  });
});

describe("photo frame", () => {
  it("fits the photo's shape from y 60 into the safe area, leaving the credit band above y 1560 and the monogram", () => {
    const wide = photoBox({}, { width: 2000, height: 1333 });
    expect(wide).toEqual({ x: 60, y: 60, w: 960, h: 640 });
    const tall = photoBox({}, { width: 1000, height: 2000 });
    expect(tall.y + tall.h + CREDIT_BAND).toBe(SAFE.y1);
    expect(tall.x - 60).toBe(1020 - (tall.x + tall.w)); // centred
    expect(tall.y + tall.h + CREDIT_BAND).toBeLessThanOrEqual(MONOGRAM_BOX.y0);
  });

  it("uses an explicit w and h as given (the photo covers it)", () => {
    expect(photoBox({ x: 100, y: 300, w: 600, h: 600 }, { width: 2000, height: 1333 })).toEqual({
      x: 100,
      y: 300,
      w: 600,
      h: 600,
    });
  });
});

describe("camera reuse (cover and Ken Burns duration)", () => {
  const SRC = { width: 2000, height: 1000 };
  const SQUARE = { x: 60, y: 60, w: 800, h: 800 };

  it("cover fills the frame where contain letterboxes", () => {
    expect(baseCamera(SRC, SQUARE).s).toBeCloseTo(0.4);
    expect(baseCamera(SRC, SQUARE, true).s).toBeCloseTo(0.8);
    expect(keyCamera({ rect: [0, 0, 2000, 1000] }, SRC, SQUARE, true).s).toBeCloseTo(0.8); // never below cover
  });

  it("a key's dur stretches the eased move; without it the clip move time applies", () => {
    const key = { at: "k", t0: 1, rect: [0, 0, 500, 250] as [number, number, number, number] };
    const target = keyCamera(key, SRC, SQUARE, true);
    expect(cameraAt({ ...SRC, camera: [key] }, SQUARE, 1 + CAMERA_MOVE, true)).toEqual(target);
    const slow = { ...SRC, camera: [{ ...key, dur: 6 }] };
    const mid = cameraAt(slow, SQUARE, 1 + CAMERA_MOVE, true);
    expect(mid.s).toBeLessThan(target.s);
    expect(cameraAt(slow, SQUARE, 7, true)).toEqual(target);
  });
});

const photoPart = (el: Record<string, unknown> = {}) => ({
  title: "Valencia",
  narration: "[open]This is the City of Arts and Sciences. [zoom]Look at the opera house.",
  scenes: [
    {
      at: "open",
      elements: [
        { type: "photo", at: "s", src: "arts", camera: [{ at: "zoom", rect: [200, 100, 800, 533], dur: 4 }], ...el },
      ],
    },
  ],
});
const errorsOf = (input: unknown, photos?: PhotoLibrary) => {
  const r = validatePart(input, { photos });
  return r.ok ? [] : r.errors;
};

describe("validatePart: photo", () => {
  it("accepts a library photo with a Ken Burns keyframe", () => {
    expect(errorsOf(photoPart(), LIB)).toEqual([]);
  });

  it("needs the library, and names unknown photos and markers", () => {
    expect(errorsOf(photoPart()).join()).toContain("photo library");
    const e = errorsOf(photoPart({ src: "nope", camera: [{ at: "later", rect: [0, 0, 10, 10] }] }), LIB).join("\n");
    expect(e).toContain('no photo "nope"');
    expect(e).toContain("known: arts");
    expect(e).toContain('marker "later"');
  });

  it("refuses a photo whose licence is not free or whose credit is missing", () => {
    const nc = { arts: { ...LIB.arts!, credit: { ...CREDIT, license: "CC BY-NC 2.0" } } };
    expect(errorsOf(photoPart(), nc).join()).toContain("not a free licence");
    const anon = { arts: { ...LIB.arts!, credit: { ...CREDIT, author: " " } } };
    expect(errorsOf(photoPart(), anon).join()).toContain("no author");
    const nolink = { arts: { ...LIB.arts!, credit: { ...CREDIT, sourceUrl: "" } } };
    expect(errorsOf(photoPart(), nolink).join()).toContain("source page URL");
  });

  it("keeps rects inside the photo and the frame plus its credit inside the safe area", () => {
    const e = errorsOf(
      photoPart({ y: 900, w: 960, h: 600, camera: [{ at: "zoom", rect: [1500, 0, 600, 300], dur: 99 }], color: "ink" }),
      LIB,
    ).join("\n");
    expect(e).toContain("outside the 2000x1333 photo");
    expect(e).toContain(`needs ${CREDIT_BAND} px below it`);
    expect(e).toContain("dur: 99 is outside");
    expect(e).toContain(".color: unknown field");
  });

  it("asks for a wider frame when the credit would need more than two lines", () => {
    const long = {
      arts: {
        ...LIB.arts!,
        credit: { ...CREDIT, author: "A very long list of several photographers and their many affiliations" },
      },
    };
    expect(errorsOf(photoPart({ w: 400 }), long).join()).toContain("widen the frame");
  });

  it("caps camera keyframes per photo at 40", () => {
    const keys = (n: number) => ({
      camera: Array.from({ length: n }, () => ({ at: "zoom", rect: [200, 100, 800, 533] })),
    });
    expect(errorsOf(photoPart(keys(41)), LIB).join()).toContain("at most 40");
    expect(errorsOf(photoPart(keys(40)), LIB)).toEqual([]);
  });
});

describe("compile and render", () => {
  it("resolves the frame, times keyframes, carries the credit line and lists full credits on the part", async () => {
    const p = validatePart(photoPart(), { photos: LIB });
    if (!p.ok) throw new Error(p.errors.join());
    const { timed } = await compilePart(p.part, new FakeTts(), 2, "", {}, SOURCES);
    const el = timed.elements[0] as Extract<TimedElement, { type: "photo" }>;
    expect(el).toMatchObject({
      x: 60,
      y: 60,
      w: 960,
      h: 640,
      webp: "/feed/photos/arts.webp",
      jpg: "/feed/photos/arts.jpg",
      credit: "Photo: Diego Delso, CC BY-SA 4.0, Wikimedia Commons",
    });
    expect(el.camera[0]!.t0).toBeCloseTo("This is the City of Arts and Sciences. ".length / 15.5);
    expect(el.camera[0]!.dur).toBe(4);
    expect(timed.credits).toEqual([{ photo: "arts", ...CREDIT }]);
  });

  it("fails the build when a photo has no source", async () => {
    const p = validatePart(photoPart(), { photos: LIB });
    if (!p.ok) throw new Error();
    await expect(compilePart(p.part, new FakeTts(), 1, "")).rejects.toThrow('photo "arts"');
  });

  const el: TimedElement = {
    type: "photo",
    at: "s",
    src: "arts",
    t0: 1,
    t1: 8,
    x: 60,
    y: 60,
    w: 960,
    h: 640,
    width: 2000,
    height: 1333,
    webp: "/feed/photos/arts.webp",
    jpg: "/feed/photos/arts.jpg",
    credit: creditLine(CREDIT),
    camera: [{ at: "k", t0: 4, rect: [0, 0, 1000, 667] }],
  };
  const part = (elements: TimedElement[]): TimedPart => ({
    n: 1,
    title: "t",
    kind: "main",
    audioUrl: "",
    durationSec: 10,
    captions: [],
    pauses: [],
    elements,
  });

  it("draws the photo as an image op in a hairline frame with the muted small-caps credit under it", () => {
    const ops = frameAt(part([el]), 2, 0);
    const img = ops.find((o): o is Extract<DrawOp, { type: "image" }> => o.type === "image")!;
    expect(img).toMatchObject({ key: "/feed/photos/arts.webp", color: THEME.rule, dx: 60, dy: 60 });
    expect(img.dw).toBeCloseTo(960);
    expect(ops.find((o) => o.type === "rect")).toMatchObject({
      x: 60,
      y: 60,
      w: 960,
      h: 640,
      color: THEME.muted,
      width: 2,
    });
    const credit = ops.find(
      (o): o is Extract<DrawOp, { type: "text" }> => o.type === "text" && o.text.startsWith("Photo:"),
    )!;
    expect(credit).toMatchObject({
      text: "Photo: Diego Delso, CC BY-SA 4.0, Wikimedia Commons",
      color: THEME.muted,
      x: 60,
      y: 60 + 640 + CREDIT_TOP,
    });
    expect(credit.font).toContain(`small-caps 500 ${CREDIT_SIZE}px`);
    // zoomed in after the keyframe settles
    const zoomed = frameAt(part([el]), 6, 0).find((o): o is Extract<DrawOp, { type: "image" }> => o.type === "image")!;
    expect(zoomed.sw).toBeLessThan(1100);
  });

  it("the credit fades with the photo and is gone when the photo is", () => {
    const at = (t: number) =>
      frameAt(part([el]), t, 0).filter((o) => o.type === "image" || (o.type === "text" && o.text.startsWith("Photo:")));
    expect(at(0.5)).toEqual([]);
    const fading = at(1.1);
    expect(fading).toHaveLength(2);
    expect(fading[0]!.opacity).toBe(fading[1]!.opacity);
    expect(at(9)).toEqual([]);
  });

  it("paint draws the loaded photo and fills the placeholder while it loads", () => {
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_t, k) =>
          typeof k === "string" &&
          /^(drawImage|fillRect|strokeRect|fillText|beginPath|moveTo|lineTo|stroke|setLineDash)$/.test(k)
            ? () => calls.push(k)
            : undefined,
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    const op = frameAt(part([el]), 2, 0).filter((o) => o.type === "image");
    paint(ctx, op, () => null);
    expect(calls.filter((c) => c !== "setLineDash")).toEqual(["fillRect"]);
    calls.length = 0;
    paint(ctx, op, () => ({}) as CanvasImageSource);
    expect(calls.filter((c) => c !== "setLineDash")).toEqual(["drawImage"]);
  });
});
