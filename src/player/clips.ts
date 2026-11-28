import { clipKey, type ClipPlayback } from "../render/frame";
import type { TimedPart } from "../scene/types";

type Media = { video: HTMLVideoElement; poster: HTMLImageElement };

/** Seconds a playing screen recording may drift from the narration clock before it is re-seeked. */
const DRIFT_PLAYING = 0.3;
/**
 * Lip sync is tighter than a silent screen recording. Viewers notice sound leading the picture by about 45 ms or
 * lagging by about 125 ms; 80 ms stays inside that and still lets the browser play without a seek every frame.
 */
const DRIFT_SPEECH = 0.08;
/** While the narration is paused the recording shows exactly its frame. */
const DRIFT_HELD = 0.04;
const HAVE_METADATA = 1;
const HAVE_CURRENT_DATA = 2;

/**
 * The muted <video> and poster of every recording pane. Videos sit in an invisible host in the DOM (iOS decodes
 * them there) and are drawn into the canvas. Sound is always the part's audio element, never the video: a
 * talking-head part's voice is an extracted track, and the video stays muted so iOS can play it inline without a
 * second gesture. A speech pane is kept within DRIFT_SPEECH of part time; other panes may drift DRIFT_PLAYING.
 */
export class ClipMedia {
  private media = new Map<string, Media>();

  constructor(private readonly host: HTMLElement) {}

  /** Creates each pane's media once; `eager` asks the browser to load the video now (active and next part). */
  prepare(part: TimedPart, eager: boolean): void {
    part.elements.forEach((e, i) => {
      if (e.type !== "clip") return;
      e.panes.forEach((pane, j) => {
        const key = clipKey(part.n, i, j);
        let m = this.media.get(key);
        if (!m) {
          const video = document.createElement("video");
          video.muted = true;
          video.defaultMuted = true;
          video.playsInline = true;
          video.setAttribute("muted", "");
          video.setAttribute("playsinline", "");
          video.setAttribute("webkit-playsinline", "");
          video.crossOrigin = "anonymous"; // drawn into the canvas, so another origin must send CORS headers
          video.preload = "metadata";
          video.dataset.key = key;
          // MP4 first for Safari and iOS; browsers without H.264 (Playwright's Chromium) fall through to WebM.
          const sources: [string | undefined, string][] = [
            [pane.mp4, 'video/mp4; codecs="avc1.640028"'],
            [pane.webm, 'video/webm; codecs="vp9"'],
          ];
          for (const [src, type] of sources) {
            if (!src) continue;
            const s = document.createElement("source");
            s.src = src;
            s.type = type;
            video.append(s);
          }
          const poster = new Image();
          poster.crossOrigin = "anonymous";
          poster.src = pane.poster;
          this.host.append(video);
          m = { video, poster };
          this.media.set(key, m);
        }
        if (eager && m.video.preload !== "auto") m.video.preload = "auto";
      });
    });
  }

  /** The pane's current video frame, else its poster, else nothing yet. */
  source(key: string): CanvasImageSource | null {
    const m = this.media.get(key);
    if (!m) return null;
    if (m.video.readyState >= HAVE_CURRENT_DATA && !m.video.error) return m.video;
    if (m.poster.complete && m.poster.naturalWidth > 0) return m.poster;
    return null;
  }

  /** Keeps each pane at its clip time; it plays only while the narration plays. Panes of other parts pause. */
  sync(states: ClipPlayback[], playing: boolean): void {
    const live = new Set<string>();
    for (const s of states) {
      const v = this.media.get(s.key)?.video;
      if (!v) continue;
      live.add(s.key);
      if (!s.visible) {
        if (!v.paused) v.pause();
        continue;
      }
      const run = playing && s.time < s.pane.duration - 0.06;
      // A speech pane plays at 1x: part time is recording time. Seeking it harder keeps the mouth with the voice.
      const rate = s.pane.speech ? 1 : s.pane.speed;
      const drift = run ? (s.pane.speech ? DRIFT_SPEECH : DRIFT_PLAYING) : DRIFT_HELD;
      if (v.playbackRate !== rate) v.playbackRate = rate;
      if (v.readyState >= HAVE_METADATA && !v.seeking && Math.abs(v.currentTime - s.time) > drift) {
        v.currentTime = s.time;
      }
      if (run && v.paused)
        v.play().catch(() => {}); // the poster stays if it cannot play
      else if (!run && !v.paused) v.pause();
    }
    for (const [key, m] of this.media) if (!live.has(key) && !m.video.paused) m.video.pause();
  }

  /** Resolves once every visible pane shows its frame, or after `ms` (frame sheets). */
  async settled(states: ClipPlayback[], ms = 4000): Promise<void> {
    const end = performance.now() + ms;
    const ready = () =>
      states.every((s) => {
        const v = this.media.get(s.key)?.video;
        return (
          !s.visible ||
          !v ||
          v.error ||
          (v.readyState >= HAVE_CURRENT_DATA && !v.seeking && Math.abs(v.currentTime - s.time) <= DRIFT_HELD)
        );
      });
    while (!ready() && performance.now() < end) await new Promise((r) => setTimeout(r, 30));
  }

  /** Dev and e2e: where each video is. */
  state(): { key: string; time: number; paused: boolean; ready: number }[] {
    return [...this.media].map(([key, m]) => ({
      key,
      time: m.video.currentTime,
      paused: m.video.paused,
      ready: m.video.readyState,
    }));
  }
}
