import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadClips } from "../../scripts/clip";
import { loadPhotos } from "../../scripts/photo";
import {
  PART_SECONDS,
  checkThread,
  contentPaths,
  estimateSeconds,
  groundingSources,
  speakingRateAt,
  threadSlugs,
} from "../../scripts/thread-check";
import { narrationMarkers, narrationTags } from "../../src/scene/narration";
import type { AuthoredPart } from "../../src/scene/types";

const root = join(import.meta.dirname, "..", "..");
const slugs = threadSlugs(root);

// stand-in is the fixture in this repo's content/. AUGIO_CONTENT_DIR replaces that folder, so a creator
// workspace need not contain it; the cases below check the augios that folder actually holds.
it.skipIf(Boolean(process.env.AUGIO_CONTENT_DIR))("finds the stand-in thread", () => {
  expect(slugs).toContain("stand-in");
});

/** Every drafted main thread in the content base, not just the stand-in. */
describe.each(slugs)("content/%s", (slug) => {
  const paths = contentPaths(root, slug);
  const sources = groundingSources(root, slug);
  const raw = JSON.parse(readFileSync(paths.thread, "utf8")) as unknown;
  const thread = raw as AuthoredPart[];
  const pace = speakingRateAt(paths.dir);

  it("reads a pace from augio.json", () => {
    expect(pace.errors).toEqual([]);
  });

  it("passes validatePart, lintNarration, 30-60 s per part and grounding in its sources", () => {
    expect(
      checkThread(raw, sources, {
        clips: loadClips(paths.clips).clips,
        photos: loadPhotos(paths.photos).photos,
        charsPerSec: pace.charsPerSec,
      }).errors,
    ).toEqual([]);
  });

  // The platform has no cap on parts; a blog post is 2 to 6, and the codebase tour is deliberately 10.
  it("has 2 to 12 main parts", () => {
    expect(thread.length).toBeGreaterThanOrEqual(2);
    expect(thread.length).toBeLessThanOrEqual(12);
    for (const p of thread) expect(p.followup).toBeUndefined();
  });

  it.each(thread.map((p, i) => [i + 1, p] as const))("part %i lasts 30-60 s and markers drive its scenes", (_n, p) => {
    const s = estimateSeconds(p.narration, pace.charsPerSec);
    expect(s).toBeGreaterThanOrEqual(PART_SECONDS.min);
    expect(s).toBeLessThanOrEqual(PART_SECONDS.max);
    const markers = narrationMarkers(p.narration);
    expect(p.scenes.length).toBeGreaterThanOrEqual(2);
    for (const sc of p.scenes) expect(markers).toContain(sc.at);
  });

  it("uses a few soft audio tags, at most 3 per part", () => {
    const tags = thread.map((p) => narrationTags(p.narration).length);
    expect(tags.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    for (const n of tags) expect(n).toBeLessThanOrEqual(3);
  });
});
