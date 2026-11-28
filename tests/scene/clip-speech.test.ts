import { describe, expect, it } from "vitest";
import { clipPlayback, frameAt } from "../../src/render/frame";
import { compilePart } from "../../src/scene/compile";
import type { ClipLibrary } from "../../src/scene/clip";
import { MAX_CLIP_SPEECH_NARRATION, MAX_NARRATION, validatePart } from "../../src/scene/validate";
import type { AuthoredPart, TimedElement, TimedPart } from "../../src/scene/types";
import { alignRecording, SPEECH_DURATION_SLOP } from "../../src/tts/clip-speech";
import { TtsTimingError, type Aligner, type AsrWord, type TtsProvider } from "../../src/tts/types";

const FACE: ClipLibrary = {
  face: {
    name: "face",
    kind: "other",
    width: 1080,
    height: 1920,
    duration: 2,
    fps: 30,
    mp4: "face.mp4",
    poster: "face.jpg",
    audio: true,
  },
  screen: {
    name: "screen",
    kind: "browser",
    width: 1280,
    height: 720,
    duration: 8,
    fps: 30,
    mp4: "screen.mp4",
    poster: "screen.jpg",
  },
};

const sources = {
  face: { width: 1080, height: 1920, duration: 2, mp4: "/feed/clips/face.mp4", poster: "/feed/clips/face.jpg" },
  screen: { width: 1280, height: 720, duration: 8, mp4: "/feed/clips/screen.mp4", poster: "/feed/clips/screen.jpg" },
};

function speechPart(over: Record<string, unknown> = {}): AuthoredPart {
  return {
    title: "To camera",
    narration: "[hi] Hello there.",
    speech: { clip: "face" },
    scenes: [
      {
        at: "hi",
        elements: [
          {
            type: "clip",
            at: "s",
            layout: "single",
            panes: [{ src: "face", camera: [{ at: "hi", rect: [0, 0, 400, 400] }] }],
          },
        ],
      },
    ],
    ...over,
  } as AuthoredPart;
}

/** `null` means no clip library (the follow-up case). Omitted means the face library. */
const errorsOf = (input: unknown, clips: ClipLibrary | null = FACE) => {
  const r = validatePart(input, clips ? { clips } : {});
  return r.ok ? [] : r.errors;
};

const asr: AsrWord[] = [
  { word: "Hello", start: 0.4, end: 0.8 },
  { word: "there.", start: 0.8, end: 1.2 },
];

function alignerOf(words: AsrWord[] = asr, seen: { language?: string; mime?: string }[] = []): Aligner {
  return {
    identity: "scripted",
    async transcribeWords(_audio, mime, language) {
      seen.push({ mime, language });
      return words;
    },
  };
}

const throwingTts: TtsProvider = {
  async synthesize() {
    throw new Error("TTS was called");
  },
};

describe("validatePart: clip audio", () => {
  it("accepts a talking-head part whose clip has an audio track and fills the part", () => {
    expect(errorsOf(speechPart())).toEqual([]);
  });

  it("accepts a speech pane beside a silent pane that keeps its own speed", () => {
    const p = speechPart();
    const el = p.scenes[0]!.elements[0]!;
    if (el.type !== "clip") throw new Error("expected a clip");
    el.layout = "stacked";
    el.panes = [{ src: "face" }, { src: "screen", from: 1, speed: 2 }];
    expect(errorsOf(p)).toEqual([]);
  });

  it("rejects a follow-up, a missing track, a web recording and a second use", () => {
    const follow = speechPart({
      followup: { question: "Why?", research: false, sources: [] },
    });
    expect(errorsOf(follow).join()).toContain("follow-ups are voiced as synthesized narration");

    const silent = { ...FACE, face: { ...FACE.face!, audio: undefined } };
    expect(errorsOf(speechPart(), silent).join()).toContain("import it with --audio");

    const web = {
      ...FACE,
      face: {
        ...FACE.face!,
        web: {
          url: "https://ex.example",
          site: "ex.example",
          recorded: "2026-11-01",
          urlBar: 28,
          viewport: "1280x800",
        },
      },
    };
    expect(errorsOf(speechPart(), web).join()).toContain("quotes a page");

    const twice = speechPart();
    twice.scenes[0]!.elements.push(structuredClone(twice.scenes[0]!.elements[0]!));
    expect(errorsOf(twice).join()).toContain("used 2 times");
  });

  it("rejects from, speed, a late start, an early end, pause markers and voice tags", () => {
    const late = speechPart();
    const el = late.scenes[0]!.elements[0]!;
    if (el.type !== "clip") throw new Error("expected a clip");
    el.panes[0]!.from = 1;
    el.panes[0]!.speed = 2;
    expect(errorsOf(late).join()).toContain("starts at 0");
    expect(errorsOf(late).join()).toContain("speed 1");

    const twoScenes = speechPart();
    twoScenes.narration = "[hi] Hello [later] there.";
    twoScenes.scenes.push({ at: "later", elements: [] });
    expect(errorsOf(twoScenes).join()).toContain("ends before the part");

    const paused = speechPart();
    paused.narration = "[hi] Hello [pause] there.";
    expect(errorsOf(paused).join()).toContain("[pause]");

    const tagged = speechPart();
    tagged.narration = "[hi] <warmly> Hello there.";
    expect(errorsOf(tagged).join()).toContain("voice tags");
  });

  it("skips the TTS style lint and allows a longer transcript", () => {
    const hype = speechPart();
    hype.narration = "[hi] This is amazing! Really amazing!";
    expect(errorsOf(hype).join()).not.toContain("hype word");
    const synthesized = speechPart();
    delete (synthesized as { speech?: unknown }).speech;
    synthesized.narration = "[hi] This is amazing!";
    expect(errorsOf(synthesized).join()).toContain('hype word "amazing"');

    const long = "x".repeat(MAX_NARRATION + 1);
    expect(errorsOf({ ...speechPart(), narration: long }).join()).not.toContain(`at most ${MAX_NARRATION}`);
    expect(errorsOf({ ...speechPart(), narration: "x".repeat(MAX_CLIP_SPEECH_NARRATION + 1) }).join()).toContain(
      `at most ${MAX_CLIP_SPEECH_NARRATION}`,
    );
    expect(errorsOf({ ...speechPart(), speech: undefined, narration: long }).join()).toContain(
      `at most ${MAX_NARRATION}`,
    );
  });

  it("needs the recordings, and refuses a clip the part does not show", () => {
    expect(errorsOf(speechPart(), null).join()).toContain("needs the agu's recordings");
    const missing = speechPart();
    const el = missing.scenes[0]!.elements[0]!;
    if (el.type !== "clip") throw new Error("expected a clip");
    el.panes[0]!.src = "screen";
    expect(errorsOf(missing).join()).toContain('recording "face" is not on screen');
  });
});

describe("compilePart with an aligner", () => {
  it("aligns the recording and does not call TTS; the face spans the part and clip time is part time", async () => {
    const seen: { language?: string; mime?: string }[] = [];
    const { timed, audio, mime } = await compilePart(
      speechPart(),
      throwingTts,
      1,
      "/a.mp3",
      sources,
      {},
      {
        aligner: alignerOf(asr, seen),
        audio: new Uint8Array([1, 2, 3]),
        mime: "audio/mpeg",
        language: "en",
      },
    );
    expect(mime).toBe("audio/mpeg");
    expect(audio).toEqual(new Uint8Array([1, 2, 3]));
    expect(seen).toEqual([{ mime: "audio/mpeg", language: "en" }]);
    expect(timed.speechClip).toBe("face");
    expect(timed.durationSec).toBe(2);
    expect(timed.pauses).toEqual([]);
    const el = timed.elements[0] as Extract<TimedElement, { type: "clip" }>;
    expect(el.t0).toBe(0);
    expect(el.t1).toBe(2);
    expect(el.panes[0]).toMatchObject({ speech: true, from: 0, speed: 1, src: "face" });
    // The camera still follows the word, which starts at 0.4s, not at the clip's appearance.
    expect(el.panes[0]!.camera[0]!.t0).toBeCloseTo(0.4);
    expect(timed.captions[0]!.t0).toBeCloseTo(0.4);
    for (const t of [0, 0.4, 1, 1.5]) {
      expect(clipPlayback(timed, t)[0]!.time).toBeCloseTo(t);
    }
  });

  it("keeps a second pane on the narration clock", async () => {
    const p = speechPart();
    const el = p.scenes[0]!.elements[0]!;
    if (el.type !== "clip") throw new Error("expected a clip");
    el.layout = "stacked";
    el.panes = [{ src: "face" }, { src: "screen", speed: 2 }];
    const { timed } = await compilePart(
      p,
      throwingTts,
      1,
      "",
      sources,
      {},
      {
        aligner: alignerOf(),
        audio: new Uint8Array([9]),
        mime: "audio/mpeg",
        language: "en",
      },
    );
    const panes = (timed.elements[0] as Extract<TimedElement, { type: "clip" }>).panes;
    expect(panes[1]!.speech).toBeUndefined();
    expect(panes[1]!.speed).toBe(2);
    const at = clipPlayback(timed, 1);
    expect(at[0]!.time).toBeCloseTo(1);
    expect(at[1]!.time).toBeCloseTo(2);
  });

  it("refuses a speech clip whose from or speed is not the part clock, before aligning", async () => {
    const p = speechPart();
    const el = p.scenes[0]!.elements[0]!;
    if (el.type !== "clip") throw new Error("expected a clip");
    el.panes[0]!.from = 2;
    const aligner: Aligner = {
      identity: "no",
      async transcribeWords() {
        throw new Error("aligned");
      },
    };
    await expect(
      compilePart(
        p,
        throwingTts,
        1,
        "",
        sources,
        {},
        {
          aligner,
          audio: new Uint8Array([1]),
          mime: "audio/mpeg",
          language: "en",
        },
      ),
    ).rejects.toThrow(/from must be 0 and speed must be 1/);
  });

  it("refuses an aligner on a synthesized part and a speech file whose duration is a different take", async () => {
    const plain = speechPart();
    delete (plain as { speech?: unknown }).speech;
    await expect(
      compilePart(
        plain,
        throwingTts,
        1,
        "",
        sources,
        {},
        {
          aligner: alignerOf(),
          audio: new Uint8Array([1]),
          mime: "audio/mpeg",
          language: "en",
        },
      ),
    ).rejects.toThrow(/speech is synthesized/);

    const replay: TtsProvider = {
      async synthesize() {
        return {
          audio: new Uint8Array(),
          mime: "audio/wav",
          durationSec: 2 + SPEECH_DURATION_SLOP + 0.1,
          words: [
            { word: "Hello", start: 0.33, end: 0.6, charStart: 0, charEnd: 5 },
            { word: "there.", start: 0.6, end: 1, charStart: 6, charEnd: 12 },
          ],
        };
      },
    };
    await expect(compilePart(speechPart(), replay, 1, "/a.wav", sources)).rejects.toThrow(/re-align the recording/);
  });

  it("replays uploaded words without an aligner, and still shows the face from the start of the part", async () => {
    const replay: TtsProvider = {
      async synthesize() {
        return {
          audio: new Uint8Array(),
          mime: "audio/wav",
          durationSec: 2,
          words: [
            { word: "Hello", start: 0.33, end: 0.6, charStart: 0, charEnd: 5 },
            { word: "there.", start: 0.6, end: 1.1, charStart: 6, charEnd: 12 },
          ],
        };
      },
    };
    const { timed } = await compilePart(speechPart(), replay, 1, "/a.wav", sources);
    expect(timed.captions[0]!.t0).toBeCloseTo(0.33);
    expect((timed.elements[0] as Extract<TimedElement, { type: "clip" }>).t0).toBe(0);
    expect(timed.elements[0]).toMatchObject({ t1: 2 });
  });
});

describe("alignRecording", () => {
  it("keeps the clip duration when the last word ends inside it, and refuses a transcript that runs past it", async () => {
    const fit = await alignRecording("Hello there.", {
      aligner: alignerOf(),
      audio: new Uint8Array([1]),
      mime: "audio/mpeg",
      language: "en",
      durationSec: 2,
    });
    expect(fit.durationSec).toBe(2);
    expect(fit.words[0]!.word).toBe("Hello");
    await expect(
      alignRecording("Hello there.", {
        aligner: alignerOf([
          { word: "Hello", start: 0, end: 0.4 },
          { word: "there.", start: 0.4, end: 2.6 },
        ]),
        audio: new Uint8Array([1]),
        mime: "audio/mpeg",
        language: "en",
        durationSec: 2,
      }),
    ).rejects.toBeInstanceOf(TtsTimingError);
  });
});

describe("a speech clip does not fade", () => {
  const pane = {
    src: "face",
    width: 1080,
    height: 1920,
    duration: 2,
    mp4: "a.mp4",
    poster: "a.jpg",
    from: 0,
    speed: 1,
    camera: [],
  };
  const part = (speech: boolean): TimedPart => ({
    n: 1,
    title: "t",
    kind: "main",
    audioUrl: "",
    durationSec: 2,
    captions: [],
    pauses: [],
    elements: [
      {
        type: "clip",
        at: "s",
        layout: "single",
        panes: [{ ...pane, ...(speech ? { speech: true } : {}) }],
        t0: 0,
        t1: 2,
      },
    ],
  });
  const opacity = (speech: boolean, t: number) => frameAt(part(speech), t, 0).find((o) => o.type === "video")?.opacity;

  it("stays fully opaque for the whole part, while a screen recording still fades", () => {
    expect(opacity(true, 0)).toBe(1);
    expect(opacity(true, 0.05)).toBe(1);
    expect(opacity(true, 1.95)).toBe(1);
    expect(opacity(false, 0.05)).toBeLessThan(1);
    expect(opacity(false, 1.95)).toBeLessThan(1);
  });
});
