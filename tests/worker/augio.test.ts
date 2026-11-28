import { describe, expect, it } from "vitest";
import {
  LIMITS,
  RESERVED_HANDLES,
  contentTypeFor,
  isServed,
  mediaUrl,
  parseManifest,
  safeFilePath,
  validHandle,
  validSlug,
  versionPrefix,
  type VersionFile,
} from "../../worker/augio";

const sha = (c = "a") => c.repeat(64);

function file(path: string, over: Partial<VersionFile> = {}): VersionFile {
  return { path, size: 100, sha256: sha(), contentType: contentTypeFor(path)!, ...over };
}

function manifest(files: unknown[]) {
  return { files };
}

/** Asserts parseManifest refuses, and that the error is a non-empty one-liner. */
function expectRefused(x: unknown) {
  const r = parseManifest(x);
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.error.length).toBeGreaterThan(0);
    expect(r.error).not.toContain("\n");
  }
}

describe("validHandle", () => {
  it("accepts ordinary creator handles", () => {
    expect(validHandle("fuszti")).toBe(true);
    expect(validHandle("cubix")).toBe(true);
  });

  it("rejects bad shapes", () => {
    for (const s of ["a", "-ab", "ab-", "A1", "a_b", "a".repeat(41)]) {
      expect(validHandle(s)).toBe(false);
    }
  });

  it("rejects reserved words", () => {
    for (const s of ["api", "m", "fuszti-admin"]) {
      expect(validHandle(s)).toBe(false);
    }
    expect(RESERVED_HANDLES).toEqual(
      expect.arrayContaining([
        "api",
        "m",
        "assets",
        "feed",
        "admin",
        "a",
        "static",
        "creator",
        "session",
        "fuszti-admin",
        "www",
        "app",
        "login",
        "health",
        "fonts",
        "public",
      ]),
    );
  });
});

describe("validSlug", () => {
  it("accepts slugs", () => {
    expect(validSlug("intro")).toBe(true);
    expect(validSlug("claude-code-setup")).toBe(true);
  });

  it("rejects the same bad shapes", () => {
    for (const s of ["a", "-ab", "ab-", "A1", "a_b", "a".repeat(41)]) {
      expect(validSlug(s)).toBe(false);
    }
  });

  it("does not apply the reserved list", () => {
    expect(validSlug("api")).toBe(true);
  });
});

describe("safeFilePath", () => {
  it("accepts safe media and data paths", () => {
    for (const p of [
      "audio/part-1.mp3",
      "clips/qa-terminal.mp4",
      "speech/part-1.json",
      "curated/source.md",
      "augio.json",
    ]) {
      expect(safeFilePath(p)).toBe(p);
    }
  });

  it("refuses path traversal and unsafe shapes", () => {
    const bad = [
      "../x",
      "/x",
      "a//b",
      "a\\b",
      "%2e%2e/x",
      "A.json",
      "x.svg",
      "x.html",
      "",
      "a".repeat(201),
      "a\u0000b",
      ".hidden",
      "a/./b",
      "audio/..",
    ];
    for (const p of bad) {
      expect(safeFilePath(p)).toBeNull();
    }
  });
});

describe("contentTypeFor", () => {
  it("maps known extensions", () => {
    const cases: [string, string][] = [
      [".mp3", "audio/mpeg"],
      [".wav", "audio/wav"],
      [".mp4", "video/mp4"],
      [".webm", "video/webm"],
      [".webp", "image/webp"],
      [".jpg", "image/jpeg"],
      [".jpeg", "image/jpeg"],
      [".png", "image/png"],
      [".md", "text/markdown"],
      [".json", "application/json"],
    ];
    for (const [ext, ct] of cases) {
      expect(contentTypeFor(`x${ext}`)).toBe(ct);
    }
  });

  it("returns null for refused or missing extensions", () => {
    for (const p of ["x.svg", "x.html", "x.js", "x.exe", "noext"]) {
      expect(contentTypeFor(p)).toBeNull();
    }
  });
});

describe("isServed", () => {
  it("serves audio, video and images under the served prefixes", () => {
    for (const p of ["audio/part-1.mp3", "clips/a.mp4", "clips/a.webm", "photos/a.webp", "assets/logo.png"]) {
      expect(isServed(p)).toBe(true);
    }
  });

  it("does not serve data, curated, speech or root files", () => {
    for (const p of [
      "clips/a.json",
      "photos/a.json",
      "curated/x.md",
      "speech/part-1.json",
      "feed.json",
      "augio.json",
      "thread.json",
      "audio/x.json",
    ]) {
      expect(isServed(p)).toBe(false);
    }
  });
});

describe("storage and media URLs", () => {
  it("builds the version prefix", () => {
    expect(versionPrefix("c1", "intro", 2)).toBe("augios/c1/intro/2/");
  });

  it("builds the media URL", () => {
    expect(mediaUrl("fuszti", "intro", 2, "audio/part-1.mp3")).toBe("/m/fuszti/intro/2/audio/part-1.mp3");
  });
});

describe("parseManifest", () => {
  it("accepts a minimal good manifest", () => {
    expect(parseManifest(manifest([file("augio.json"), file("thread.json")]))).toEqual({
      ok: true,
      files: [file("augio.json"), file("thread.json")],
    });
  });

  it("refuses duplicate paths", () => {
    expectRefused(manifest([file("augio.json"), file("augio.json"), file("thread.json")]));
  });

  it("refuses a 63-character hash", () => {
    expectRefused(manifest([file("augio.json", { sha256: "a".repeat(63) }), file("thread.json")]));
  });

  it("refuses an uppercase hash", () => {
    expectRefused(manifest([file("augio.json", { sha256: "A".repeat(64) }), file("thread.json")]));
  });

  it("refuses a file over the per-file cap", () => {
    expectRefused(manifest([file("augio.json", { size: LIMITS.fileBytes + 1 }), file("thread.json")]));
  });

  it("refuses a total over the per-version cap", () => {
    const big = Array.from({ length: 7 }, (_, i) => file(`audio/${i}.mp3`, { size: 50_000_000 }));
    expectRefused(manifest([file("augio.json"), file("thread.json"), ...big]));
  });

  it("refuses more than LIMITS.files files", () => {
    const rest = (n: number) => Array.from({ length: n }, (_, i) => file(`audio/${i}.mp3`));
    expect(parseManifest(manifest([file("augio.json"), file("thread.json"), ...rest(398)])).ok).toBe(true);
    expectRefused(manifest([file("augio.json"), file("thread.json"), ...rest(399)]));
  });

  it("refuses a path safeFilePath rejects", () => {
    expectRefused(manifest([file("../evil.mp3"), file("thread.json")]));
  });

  it("refuses a wrong contentType", () => {
    expectRefused(manifest([file("augio.json", { contentType: "text/plain" }), file("thread.json")]));
  });

  it("refuses an unknown key on an entry", () => {
    expectRefused(manifest([{ ...file("augio.json"), extra: 1 }, file("thread.json")]));
  });

  it("refuses a manifest without augio.json", () => {
    expectRefused(manifest([file("thread.json")]));
  });

  it("refuses a manifest without thread.json", () => {
    expectRefused(manifest([file("augio.json")]));
  });
});
