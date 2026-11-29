import { parseNarration } from "./narration";
import type { TtsProvider } from "../tts/types";
import { TtsTimingError } from "../tts/types";
import { CLIP_BOX, resolveCameraRect, type ClipEvent } from "./clip";
import { CREDIT_BAND, creditLine, photoBox } from "./photo";
import { layoutDiagram } from "./diagram";
import { layoutStack } from "./stack";
import type { AuthoredPart, ClipSource, Element, PhotoSource, TimedElement, TimedPart } from "./types";

/**
 * Compiles an authored part into seconds-based timing against the provider's word timings. `clips` maps recording
 * names to their URLs and size (and record-web events, which resolve `event:<label>` camera rects), `photos` library photo names to their URLs, size and credit.
 */
export async function compilePart(
  part: AuthoredPart,
  tts: TtsProvider,
  n: number,
  audioUrl: string,
  clips: Record<string, ClipSource & { events?: ClipEvent[] }> = {},
  photos: Record<string, PhotoSource> = {},
): Promise<{ timed: TimedPart; audio: Uint8Array; mime: string }> {
  const parsed = parseNarration(part.narration);
  const res = await tts.synthesize(parsed.spoken);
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
    // A stack becomes the text, pill and code elements it lays out; nothing after this point knows stacks.
    for (const el of scene.elements.flatMap((e) =>
      e.type === "stack" ? layoutStack(e).elements.map((x) => x.element) : [e],
    )) {
      const t0 = Math.min(resolve(el.at), dur);
      const until = el.until === undefined ? sceneEnd : resolve(el.until);
      if (until < resolve(el.at)) {
        throw new Error(
          `scene "${scene.at}": until ${el.until === undefined ? "(scene end)" : JSON.stringify(el.until)} resolves before at ${JSON.stringify(el.at)} (${until.toFixed(2)}s < ${resolve(el.at).toFixed(2)}s)`,
        );
      }
      const t1 = Math.min(until, dur);
      if (t1 < t0) {
        throw new Error(
          `scene "${scene.at}": element ends (${t1.toFixed(2)}s) before it starts (${t0.toFixed(2)}s); check at ${JSON.stringify(el.at)} and until ${JSON.stringify(el.until)}`,
        );
      }
      elements.push(timedElement(el, t0, t1, resolve, clips, photos));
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
      return {
        ...src,
        src: p.src,
        from: p.from ?? 0,
        ...(p.to !== undefined ? { to: p.to } : {}),
        speed: p.speed ?? 1,
        camera,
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
  if (el.type === "diagram") {
    // A node shows from its own marker (never before the diagram); an arrow once both its nodes are shown, or later.
    const { nodes, edges } = layoutDiagram(el);
    const box = new Map(nodes.map((b) => [b.id, b]));
    const shown = new Map(el.nodes.map((n) => [n.id, Math.max(t0, n.at ? resolve(n.at) : t0)]));
    return {
      ...el,
      t0,
      t1,
      nodes: el.nodes.map((n) => ({ ...n, ...box.get(n.id)!, t0: shown.get(n.id)! })),
      edges: el.edges.flatMap((e) => {
        const path = edges.find((p) => p.from === e.from && p.to === e.to);
        if (!path) return [];
        const after = Math.max(shown.get(e.from)!, shown.get(e.to)!);
        return [{ ...e, points: path.points, t0: e.at ? Math.max(after, resolve(e.at)) : after }];
      }),
    };
  }
  if (el.type === "code" && el.highlight) {
    return { ...el, t0, t1, highlight: el.highlight.map((h) => ({ ...h, t0: resolve(h.at) })) };
  }
  return { ...el, t0, t1 } as TimedElement;
}
