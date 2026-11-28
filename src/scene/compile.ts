import { alignRecording, SPEECH_DURATION_SLOP, type ClipSpeechInput } from "../tts/clip-speech";
import { TtsTimingError, type TtsProvider, type TtsResult } from "../tts/types";
import { CLIP_BOX, resolveCameraRect, type ClipEvent } from "./clip";
import { parseNarration } from "./narration";
import { CREDIT_BAND, creditLine, photoBox } from "./photo";
import type { AuthoredPart, ClipSource, Element, PhotoSource, TimedElement, TimedPart } from "./types";

export type { ClipSpeechInput };

/** The panes whose recording is `name`: a speech part has exactly one, at from 0 and speed 1. */
function findSpeechPanes(part: AuthoredPart, name: string): { from?: number; speed?: number }[] {
  const out: { from?: number; speed?: number }[] = [];
  for (const scene of part.scenes) {
    for (const el of scene.elements) {
      if (el.type !== "clip") continue;
      for (const pane of el.panes) if (pane.src === name) out.push(pane);
    }
  }
  return out;
}

/**
 * Compiles an authored part into seconds-based timing. Synthesized parts use `tts`. A part with `speech.clip` uses
 * `clipSpeech` (an aligner over the clip's extracted audio) when the caller has the bytes, or `tts` when the words
 * were already aligned (the Worker's replay voice). `clips` maps recording names to their URLs and size (and
 * record-web events, which resolve `event:<label>` camera rects), `photos` library photo names to their URLs, size
 * and credit.
 */
export async function compilePart(
  part: AuthoredPart,
  tts: TtsProvider,
  n: number,
  audioUrl: string,
  clips: Record<string, ClipSource & { events?: ClipEvent[] }> = {},
  photos: Record<string, PhotoSource> = {},
  clipSpeech?: ClipSpeechInput,
): Promise<{ timed: TimedPart; audio: Uint8Array; mime: string }> {
  const parsed = parseNarration(part.narration);
  const speechName = part.speech?.clip;
  if (speechName) {
    const found = findSpeechPanes(part, speechName);
    if (found.length !== 1) {
      throw new Error(`clip ${JSON.stringify(speechName)} must be exactly one pane of the part, found ${found.length}`);
    }
    const pane = found[0]!;
    if ((pane.from ?? 0) !== 0 || (pane.speed ?? 1) !== 1) {
      throw new Error(`clip ${JSON.stringify(speechName)} is the part's speech, so from must be 0 and speed must be 1`);
    }
  } else if (clipSpeech) {
    throw new Error("an aligner was given for a part whose speech is synthesized");
  }
  const speechSrc = speechName ? clips[speechName] : undefined;
  if (speechName && !speechSrc) throw new Error(`clip ${JSON.stringify(speechName)} has no recording to play`);

  // Replay (no clipSpeech) still goes through `tts`: the Worker has the aligned words and never the audio bytes.
  const res: TtsResult =
    speechName && speechSrc && clipSpeech
      ? await alignRecording(parsed.spoken, { ...clipSpeech, durationSec: speechSrc.duration })
      : await tts.synthesize(parsed.spoken);
  if (speechName && speechSrc && Math.abs(res.durationSec - speechSrc.duration) > SPEECH_DURATION_SLOP) {
    throw new Error(
      `part speech is ${res.durationSec.toFixed(2)}s but clip ${JSON.stringify(speechName)} is ${speechSrc.duration.toFixed(2)}s; re-align the recording`,
    );
  }
  // The API times tag characters too; a tag is never a caption or a marker target, so its words are dropped.
  const inTag = (w: { charStart: number; charEnd: number }) =>
    parsed.tags.some((t) => w.charStart < t.spokenEnd && w.charEnd > t.spokenStart);
  const words = res.words.filter((w) => !inTag(w));
  if (parsed.spoken !== "" && words.length === 0) {
    throw new TtsTimingError("the TTS provider returned no word timings, so markers cannot be placed");
  }
  const dur = res.durationSec;

  /** Time of the first word starting at or after the character offset, or the end of the audio. */
  const timeAt = (charOffset: number): number => {
    const w = words.find((x) => x.charStart >= charOffset);
    return w ? Math.min(w.start, dur) : dur;
  };
  const markerTime = (name: string): number => {
    const off = parsed.markers[name];
    if (off === undefined) throw new Error(`marker [${name}] is not defined in the narration`);
    return timeAt(off);
  };

  const captions = parsed.captionWords.map((c) => {
    const ws = words.filter((w) => w.charStart < c.spokenEnd && w.charEnd > c.spokenStart);
    if (ws.length === 0) throw new TtsTimingError(`no word timing for caption ${JSON.stringify(c.caption)}`);
    return {
      text: c.caption,
      t0: Math.min(...ws.map((w) => w.start)),
      t1: Math.min(Math.max(...ws.map((w) => w.end)), dur),
    };
  });

  const starts = part.scenes.map((s) => markerTime(s.at));
  for (let i = 1; i < starts.length; i++) {
    if ((starts[i] as number) < (starts[i - 1] as number)) {
      throw new Error(
        `scene "${part.scenes[i]!.at}" starts before scene "${part.scenes[i - 1]!.at}"; scenes must follow narration order`,
      );
    }
  }
  const elements: TimedElement[] = [];
  part.scenes.forEach((scene, i) => {
    const sceneStart = starts[i] as number;
    const sceneEnd = i + 1 < starts.length ? (starts[i + 1] as number) : dur;
    const resolve = (name: string) => (name === "s" ? sceneStart : name === "end" ? sceneEnd : markerTime(name));
    for (const el of scene.elements) {
      let t0 = Math.min(resolve(el.at), dur);
      const until = el.until === undefined ? sceneEnd : resolve(el.until);
      if (until < resolve(el.at)) {
        throw new Error(
          `scene "${scene.at}": until ${el.until === undefined ? "(scene end)" : JSON.stringify(el.until)} resolves before at ${JSON.stringify(el.at)} (${until.toFixed(2)}s < ${resolve(el.at).toFixed(2)}s)`,
        );
      }
      let t1 = Math.min(until, dur);
      if (t1 < t0) {
        throw new Error(
          `scene "${scene.at}": element ends (${t1.toFixed(2)}s) before it starts (${t0.toFixed(2)}s); check at ${JSON.stringify(el.at)} and until ${JSON.stringify(el.until)}`,
        );
      }
      // The face is on screen for the whole part, including a breath before the first word. Markers still time
      // the camera and every other element. Leading silence would otherwise hide the clip until the first word.
      if (speechName && el.type === "clip" && el.panes.some((p) => p.src === speechName)) {
        t0 = 0;
        t1 = dur;
      }
      elements.push(timedElement(el, t0, t1, resolve, clips, photos, speechName));
    }
  });

  const timed: TimedPart = {
    n,
    title: part.title,
    kind: part.followup ? "followup" : "main",
    audioUrl,
    durationSec: dur,
    captions,
    pauses: parsed.pauses.map(timeAt),
    elements,
    ...(speechName ? { speechClip: speechName } : {}),
  };
  if (part.followup) timed.followup = part.followup;
  const shown = [
    ...new Set(part.scenes.flatMap((s) => s.elements.flatMap((e) => (e.type === "photo" ? [e.src] : [])))),
  ];
  if (shown.length) timed.credits = shown.map((photo) => ({ photo, ...photos[photo]!.credit }));
  return { timed, audio: res.audio, mime: res.mime };
}

function timedElement(
  el: Element,
  t0: number,
  t1: number,
  resolve: (name: string) => number,
  clips: Record<string, ClipSource & { events?: ClipEvent[] }>,
  photos: Record<string, PhotoSource>,
  speechName: string | undefined,
): TimedElement {
  if (el.type === "photo") {
    const p = photos[el.src];
    if (!p) throw new Error(`photo ${JSON.stringify(el.src)} is not in the photo library`);
    const camera = (el.camera ?? []).map((k) => ({ ...k, t0: resolve(k.at) })).sort((a, b) => a.t0 - b.t0);
    return {
      type: "photo",
      at: el.at,
      ...(el.until !== undefined ? { until: el.until } : {}),
      src: el.src,
      t0,
      t1,
      ...photoBox(el, p),
      width: p.width,
      height: p.height,
      webp: p.webp,
      jpg: p.jpg,
      credit: creditLine(p.credit),
      camera,
    };
  }
  if (el.type === "clip") {
    const panes = el.panes.map((p) => {
      const found = clips[p.src];
      if (!found) throw new Error(`clip ${JSON.stringify(p.src)} has no recording to play`);
      const { events, ...src } = found;
      const camera = (p.camera ?? [])
        .map((k) => {
          const r = resolveCameraRect(k, { ...src, events });
          if ("error" in r) throw new Error(`clip ${JSON.stringify(p.src)} camera at [${k.at}]: ${r.error}`);
          return { at: k.at, rect: r.rect, ...(k.zoom !== undefined ? { zoom: k.zoom } : {}), t0: resolve(k.at) };
        })
        .sort((a, b) => a.t0 - b.t0);
      const speech = speechName !== undefined && p.src === speechName;
      return {
        ...src,
        src: p.src,
        from: p.from ?? 0,
        speed: p.speed ?? 1,
        camera,
        ...(speech ? { speech: true } : {}),
      };
    });
    const credits = [...new Set(panes.flatMap((p) => (p.credit ? [p.credit] : [])))];
    // The credit line sits under the frame, so a web recording's default frame ends one credit band higher. The
    // player reads h for the frame's height, so always emit the effective height validate checked, credited or not.
    const y = el.y ?? CLIP_BOX.y;
    const h = el.h ?? CLIP_BOX.y + CLIP_BOX.h - (credits.length ? CREDIT_BAND : 0) - y;
    if (!credits.length) return { ...el, h, t0, t1, panes };
    return { ...el, h, t0, t1, panes, credit: credits.join(" · ") };
  }
  if (el.type === "code" && el.highlight) {
    return { ...el, t0, t1, highlight: el.highlight.map((h) => ({ ...h, t0: resolve(h.at) })) };
  }
  return { ...el, t0, t1 } as TimedElement;
}
