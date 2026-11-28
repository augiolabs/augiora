import type { TimedPart } from "../scene/types";

/**
 * The library photos a part shows, keyed by their WebP URL (the `image` op's key). Loaded for the active and the next
 * part; a browser without WebP (iOS before 14) gets the JPEG. Until a photo has loaded, the frame shows a placeholder.
 */
export class PhotoMedia {
  private images = new Map<string, HTMLImageElement>();

  constructor(private readonly create: () => HTMLImageElement = () => new Image()) {}

  /** Starts loading the part's photos when `eager` (the active and the next part); others wait until then. */
  prepare(part: TimedPart, eager: boolean): void {
    if (!eager) return;
    for (const e of part.elements) {
      if (e.type !== "photo" || this.images.has(e.webp)) continue;
      const img = this.create();
      img.crossOrigin = "anonymous"; // drawn into the canvas, so another origin must send CORS headers
      img.decoding = "async";
      const jpg = e.jpg;
      img.addEventListener("error", function fallback() {
        img.removeEventListener("error", fallback);
        img.src = jpg;
      });
      img.src = e.webp;
      this.images.set(e.webp, img);
    }
  }

  /** The loaded photo, or null while it loads (or if it failed). */
  source(key: string): CanvasImageSource | null {
    const img = this.images.get(key);
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  /** Resolves once every photo of the part has loaded or failed, or after `ms` (frame sheets). */
  async settled(part: TimedPart, ms = 4000): Promise<void> {
    const end = performance.now() + ms;
    const imgs = part.elements.flatMap((e) => (e.type === "photo" ? [this.images.get(e.webp)] : []));
    while (imgs.some((i) => i && !i.complete) && performance.now() < end) await new Promise((r) => setTimeout(r, 30));
  }

  /** Dev and e2e: each photo's URL and whether it is drawable. */
  state(): { key: string; src: string; loaded: boolean }[] {
    return [...this.images].map(([key, img]) => ({
      key,
      src: img.currentSrc || img.src,
      loaded: img.complete && img.naturalWidth > 0,
    }));
  }
}
