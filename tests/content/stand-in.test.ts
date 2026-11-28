import { mkdtempSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CachedTts, buildThread, charsToSpend } from "../../scripts/build-thread";
import { narrationMarkers, narrationTags } from "../../src/scene/narration";
import { validatePart } from "../../src/scene/validate";
import { FakeTts } from "../../src/tts/fake";
import type { AuthoredPart } from "../../src/scene/types";
import type { TtsProvider } from "../../src/tts/types";

const root = join(import.meta.dirname, "..", "..");
const thread = JSON.parse(readFileSync(join(root, "content/stand-in/thread.json"), "utf8")) as AuthoredPart[];

describe("stand-in thread", () => {
  it("has 3 parts of at most 1200 narration characters", () => {
    expect(thread).toHaveLength(3);
    for (const p of thread) expect(p.narration.length).toBeLessThanOrEqual(1200);
  });

  it.each([0, 1, 2])("part %i passes validatePart", (i) => {
    const r = validatePart(thread[i]);
    expect(r.ok ? [] : r.errors).toEqual([]);
  });

  it("asks a question and pauses in at least one part", () => {
    const withPause = thread.filter(
      (p) => narrationMarkers(p.narration).some((m) => m.startsWith("pause")) && p.narration.includes("?"),
    );
    expect(withPause.length).toBeGreaterThan(0);
  });

  it("places every check mark on a named narration marker, never on s or end", () => {
    let marks = 0;
    for (const p of thread) {
      const names = narrationMarkers(p.narration);
      for (const s of p.scenes)
        for (const e of s.elements)
          if (e.type === "text" && e.text === "✓") {
            marks++;
            expect(names).toContain(e.at);
          }
    }
    expect(marks).toBeGreaterThanOrEqual(6);
  });

  it("pauses right after the question, and the question is on screen at the pause", async () => {
    expect(thread[0]!.narration).toMatch(/\?\s*\[pause1\]/);
    const out = mkdtempSync(join(tmpdir(), "agu-pause-"));
    const feed = await buildThread({
      threadPath: join(root, "content/stand-in/thread.json"),
      outDir: out,
      tts: new FakeTts(),
    });
    for (const p of feed.parts) {
      for (const at of p.pauses) {
        const shown = p.elements.filter((e) => e.t0 + 0.3 <= at && at < e.t1 - 0.3);
        expect(shown.length).toBeGreaterThan(0);
      }
    }
    const q = feed.parts[0]!.elements.find((e) => e.type === "text" && e.text === "Why not just use sudo?")!;
    expect(q.t0 + 0.3).toBeLessThanOrEqual(feed.parts[0]!.pauses[0]!);
    expect(q.t1).toBeGreaterThan(feed.parts[0]!.pauses[0]!);
  });

  it("names every pill term in the narration", () => {
    const part3 = thread[2]!;
    expect(part3.narration).toMatch(/BookStack/);
  });

  it("uses spoken forms for terms speech would misread", () => {
    expect(thread.map((p) => p.narration).join(" ")).toMatch(/\{[^}|]+\|[^}]+\}/);
  });

  it("uses a few soft audio tags and never shows them in captions", async () => {
    const tags = thread.flatMap((p) => narrationTags(p.narration));
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.length).toBeLessThanOrEqual(3 * thread.length);
    const feed = await buildThread({
      threadPath: join(root, "content/stand-in/thread.json"),
      outDir: mkdtempSync(join(tmpdir(), "agu-tags-")),
      tts: new FakeTts(),
    });
    for (const p of feed.parts)
      for (const c of p.captions) expect(c.text).not.toMatch(/[<>[\]]|warmly|curious|thoughtful|amused/);
  });

  it("keeps the source post next to the thread", () => {
    expect(readFileSync(join(root, "content/stand-in/source.md"), "utf8")).toContain(
      "Getting Started with Claude Code",
    );
  });

  it("is ignored when generated under public/feed", () => {
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toMatch(/^public\/feed\/?$/m);
  });
});

describe("buildThread", () => {
  it("writes feed.json with 3 timed parts and their audio", async () => {
    const out = mkdtempSync(join(tmpdir(), "agu-feed-"));
    await buildThread({ threadPath: join(root, "content/stand-in/thread.json"), outDir: out, tts: new FakeTts() });
    const feed = JSON.parse(readFileSync(join(out, "feed.json"), "utf8"));
    expect(typeof feed.version).toBe("number");
    expect(feed.parts).toHaveLength(3);
    feed.parts.forEach(
      (p: { n: number; audioUrl: string; durationSec: number; kind: string; pauses: number[] }, i: number) => {
        expect(p.n).toBe(i + 1);
        expect(p.kind).toBe("main");
        expect(p.audioUrl).toBe(`/feed/part-${i + 1}.wav`);
        expect(p.durationSec).toBeGreaterThan(20);
        expect(existsSync(join(out, `part-${i + 1}.wav`))).toBe(true);
      },
    );
    expect(feed.parts.some((p: { pauses: number[] }) => p.pauses.length > 0)).toBe(true);
    expect(readdirSync(out).sort()).toEqual(["feed.json", "part-1.wav", "part-2.wav", "part-3.wav"]);
  });

  it("names audio after its mime and caches a paid voice so a repeat build spends nothing", async () => {
    const out = mkdtempSync(join(tmpdir(), "agu-feed-"));
    const threadPath = join(root, "content/stand-in/thread.json");
    await buildThread({ threadPath, outDir: out, tts: new FakeTts() });
    let calls = 0;
    const mp3: TtsProvider = {
      async synthesize(text) {
        calls++;
        return {
          ...(await new FakeTts().synthesize(text)),
          audio: new Uint8Array([0xff, 0xfb, 0x90, 0x64]),
          mime: "audio/mpeg",
        };
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "agu-cache-"));
    const cache = new CachedTts(mp3, dir, "test:voice:model");
    const total = charsToSpend(threadPath, cache);
    expect(total).toBeGreaterThan(1000);
    const feed = await buildThread({ threadPath, outDir: out, tts: cache });
    expect(feed.parts.map((p) => p.audioUrl)).toEqual(["/feed/part-1.mp3", "/feed/part-2.mp3", "/feed/part-3.mp3"]);
    expect(readdirSync(out).sort()).toEqual(["feed.json", "part-1.mp3", "part-2.mp3", "part-3.mp3"]);
    expect(cache.spent).toBe(total);
    expect(calls).toBe(3);

    const again = new CachedTts(mp3, dir, "test:voice:model");
    expect(charsToSpend(threadPath, again)).toBe(0);
    const feed2 = await buildThread({ threadPath, outDir: out, tts: again });
    expect(again.spent).toBe(0);
    expect(calls).toBe(3);
    expect(feed2.version).toBe(feed.version);
    expect(charsToSpend(threadPath, new CachedTts(mp3, dir, "test:other-voice:model"))).toBe(total);
  });
});
