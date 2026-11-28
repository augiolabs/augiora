import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildThread } from "../../scripts/build-thread";
import { ffmpegBin, loadClips } from "../../scripts/clip";
import {
  CommonsProvider,
  MAX_DOWNLOAD_BYTES,
  MAX_WIDTH,
  USER_AGENT,
  commonsCandidate,
  commonsTitle,
  importPhoto,
  loadPhotos,
  oneLine,
  refusal,
  searchPhotos,
  searchSheetHtml,
} from "../../scripts/photo";
import { FakeTts } from "../../src/tts/fake";

/** A Commons API page as `prop=imageinfo&iiprop=url|size|mime|extmetadata` returns it (formatversion 2). */
function page(
  title: string,
  o: { license?: string; artist?: string; width?: number; nonFree?: boolean; index?: number; mime?: string } = {},
) {
  const width = o.width ?? 2400;
  const file = title.replace(/^File:/, "").replace(/ /g, "_");
  return {
    title,
    index: o.index ?? 1,
    imageinfo: [
      {
        width,
        height: width / 2,
        mime: o.mime ?? "image/jpeg",
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${file}`,
        thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${file}/2000px-${file}`,
        descriptionurl: `https://commons.wikimedia.org/wiki/${file}`,
        extmetadata: {
          LicenseShortName: { value: o.license ?? "CC BY-SA 4.0" },
          Artist: {
            value:
              o.artist ??
              '<a href="//commons.wikimedia.org/wiki/User:Diego_Delso" title="User:Diego Delso">Diego Delso</a>',
          },
          AttributionRequired: { value: "true" },
          LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
          ImageDescription: {
            value: 'The <a href="x">City of Arts and Sciences</a>, Valencia, at dusk. Second sentence.',
          },
          ...(o.nonFree ? { NonFree: { value: "true" } } : {}),
        },
      },
    ],
  };
}

/** A fetch that answers the Commons API with `pages` and any other URL with `image`; it records each request. */
function mockFetch(pages: unknown[], image = new Uint8Array([1, 2, 3])) {
  const calls: { url: string; ua: string | null }[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
    if (url.startsWith("https://commons.wikimedia.org/w/api.php")) return Response.json({ query: { pages } });
    return new Response(image, { headers: { "content-type": "image/jpeg" } });
  }) as typeof fetch;
  return { fn, calls };
}

/** A fetch that answers the API with one candidate and the download URL with a configurable (fake) response. */
function fetchWithDownload(download: { contentType?: string; contentLength?: string; body?: Uint8Array }) {
  const calls: { url: string; signal: AbortSignal | null }[] = [];
  const fn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, signal: (init?.signal as AbortSignal | null) ?? null });
    if (url.startsWith("https://commons.wikimedia.org/w/api.php"))
      return Response.json({ query: { pages: [page("File:Arts.jpg")] } });
    const res = {
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => (download.body ?? new Uint8Array([1, 2, 3])).buffer,
    } as unknown as Response;
    if (download.contentType !== undefined) res.headers.set("content-type", download.contentType);
    if (download.contentLength !== undefined) res.headers.set("content-length", download.contentLength);
    return res;
  }) as typeof fetch;
  return { fn, calls };
}

describe("user agent", () => {
  it("identifies agu-photo and a contact, never a personal URL", () => {
    expect(USER_AGENT).toMatch(/^agu-photo\/0\.1 \(/);
    expect(USER_AGENT).not.toContain("fuszti");
    expect(USER_AGENT).not.toContain("https://");
  });

  it("uses AGU_CONTACT when set, else the fallback text", async () => {
    const prev = process.env.AGU_CONTACT;
    try {
      delete process.env.AGU_CONTACT;
      vi.resetModules();
      expect((await import("../../scripts/photo")).USER_AGENT).toBe(
        "agu-photo/0.1 (set AGU_CONTACT to your site or email)",
      );
      process.env.AGU_CONTACT = "me@example.com";
      vi.resetModules();
      expect((await import("../../scripts/photo")).USER_AGENT).toBe("agu-photo/0.1 (me@example.com)");
    } finally {
      if (prev === undefined) delete process.env.AGU_CONTACT;
      else process.env.AGU_CONTACT = prev;
      vi.resetModules();
    }
  });
});

describe("Commons titles", () => {
  it.each([
    ["File:Ciutat de les Arts.jpg", "File:Ciutat de les Arts.jpg"],
    ["Ciutat_de_les_Arts.jpg", "File:Ciutat de les Arts.jpg"],
    [
      "https://commons.wikimedia.org/wiki/File:Ciutat_de_les_Arts%2C_Val%C3%A8ncia.jpg",
      "File:Ciutat de les Arts, València.jpg",
    ],
    ["https://commons.wikimedia.org/w/index.php?title=File:A_b.jpg&oldid=1", "File:A b.jpg"],
    ["https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A_b.jpg/800px-A_b.jpg", "File:A b.jpg"],
    ["https://upload.wikimedia.org/wikipedia/commons/a/ab/A_b.jpg", "File:A b.jpg"],
  ])("%s", (ref, want) => expect(commonsTitle(ref)).toBe(want));

  it("refuses URLs of other sites", () => {
    expect(() => commonsTitle("https://example.com/a.jpg")).toThrow("not a Wikimedia Commons");
  });
});

describe("Commons candidates", () => {
  it("reads licence, plain-text author, links and a sized download from extmetadata", () => {
    const c = commonsCandidate(page("File:Arts.jpg"));
    expect(c.credit).toEqual({
      author: "Diego Delso",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/Arts.jpg",
      source: "Wikimedia Commons",
    });
    expect(c.description).toBe("The City of Arts and Sciences, Valencia, at dusk.");
    expect(c.downloadUrl).toContain("/thumb/"); // 2400 px original: the 2000 px version
    expect(commonsCandidate(page("File:Small.jpg", { width: 1600 })).downloadUrl).not.toContain("/thumb/");
    expect(refusal(c)).toBeNull();
  });

  it("refuses non-free, unknown licences, missing authors and non-photos", () => {
    expect(refusal(commonsCandidate(page("File:A.jpg", { license: "CC BY-NC-SA 2.0" })))).toContain(
      "not a free licence",
    );
    expect(refusal(commonsCandidate(page("File:A.jpg", { license: "" })))).toContain("no licence");
    expect(refusal(commonsCandidate(page("File:A.jpg", { nonFree: true })))).toContain("non-free");
    expect(refusal(commonsCandidate(page("File:A.jpg", { artist: "" })))).toContain("no author");
    expect(refusal(commonsCandidate(page("File:A.svg", { mime: "image/svg+xml" })))).toContain("not a photo");
    // public domain without an author is creditable
    expect(refusal(commonsCandidate(page("File:A.jpg", { license: "Public domain", artist: "" })))).toBeNull();
  });

  it("shortens a description to its first sentence", () => {
    expect(oneLine("One. Two.")).toBe("One.");
    expect(oneLine("x ".repeat(100), 20).length).toBeLessThanOrEqual(20);
  });
});

describe("search", () => {
  it("asks the API for bitmaps with a user agent and hides files that are not free", async () => {
    const { fn, calls } = mockFetch([
      page("File:B.jpg", { index: 2, license: "CC BY-ND 4.0" }),
      page("File:A.jpg", { index: 1 }),
    ]);
    const r = await searchPhotos(new CommonsProvider(fn), "arts sciences valencia", 5);
    expect(r.free.map((c) => c.title)).toEqual(["File:A.jpg"]);
    expect(r.hidden.map((c) => c.title)).toEqual(["File:B.jpg"]);
    const u = new URL(calls[0]!.url);
    expect(u.searchParams.get("gsrsearch")).toBe("filetype:bitmap arts sciences valencia");
    expect(u.searchParams.get("gsrlimit")).toBe("5");
    expect(u.searchParams.get("iiextmetadatafilter")).toContain("LicenseShortName");
    expect(calls[0]!.ua).toBe(USER_AGENT);
  });

  it("renders a numbered contact sheet with licence, size and author", () => {
    const html = searchSheetHtml("q", [commonsCandidate(page("File:A <b>.jpg"))], [null]);
    expect(html).toContain("<b>1</b> CC BY-SA 4.0 · 2400×1200");
    expect(html).toContain("Diego Delso");
    expect(html).toContain("A &#60;b&#62;.jpg");
    expect(html).toContain("no thumbnail");
  });
});

describe("import", () => {
  const bin = ffmpegBin();
  const testJpeg = () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-photo-src-"));
    const f = join(dir, "src.jpg");
    execFileSync(bin, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=2400x1200",
      "-frames:v",
      "1",
      f,
    ]);
    return new Uint8Array(readFileSync(f));
  };

  it("downloads, scales to at most 2000 px and writes webp, jpg and a credit json", async () => {
    const { fn, calls } = mockFetch([page("File:Arts.jpg")], testJpeg());
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    const meta = await importPhoto({
      ref: "File:Arts.jpg",
      dir,
      name: "arts",
      provider: new CommonsProvider(fn),
      fetchFn: fn,
      today: "2026-10-31",
    });
    expect(meta).toMatchObject({
      name: "arts",
      width: MAX_WIDTH,
      height: 1000,
      webp: "arts.webp",
      jpg: "arts.jpg",
      title: "File:Arts.jpg",
      retrieved: "2026-10-31",
      attributionRequired: true,
    });
    expect(meta.credit.author).toBe("Diego Delso");
    expect(readFileSync(join(dir, "arts.webp")).subarray(8, 12).toString()).toBe("WEBP");
    expect(readFileSync(join(dir, "arts.jpg"))[0]).toBe(0xff);
    expect(JSON.parse(readFileSync(join(dir, "arts.json"), "utf8"))).toEqual(meta);
    expect(calls[1]!.url).toContain("/thumb/");
    expect(calls[1]!.ua).toBe(USER_AGENT);
    expect(loadPhotos(dir)).toEqual({ photos: { arts: meta }, errors: [] });
  });

  it("refuses a non-free file before downloading anything", async () => {
    const { fn, calls } = mockFetch([page("File:Arts.jpg", { license: "CC BY-NC 2.0" })]);
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    await expect(
      importPhoto({ ref: "File:Arts.jpg", dir, name: "arts", provider: new CommonsProvider(fn), fetchFn: fn }),
    ).rejects.toThrow(/refused: .*not a free licence/);
    expect(calls).toHaveLength(1);
    expect(existsSync(join(dir, "arts.json"))).toBe(false);
  });

  it("times out the API call and the download", async () => {
    const { fn, calls } = fetchWithDownload({ contentType: "image/jpeg", body: testJpeg() });
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    await importPhoto({ ref: "File:Arts.jpg", dir, name: "arts", provider: new CommonsProvider(fn), fetchFn: fn });
    // API call (30 s) and download (60 s) both carry an AbortSignal timeout.
    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(calls[1]!.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a download whose content-type is not an image, naming the URL", async () => {
    const { fn } = fetchWithDownload({ contentType: "text/html" });
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    await expect(
      importPhoto({ ref: "File:Arts.jpg", dir, name: "arts", provider: new CommonsProvider(fn), fetchFn: fn }),
    ).rejects.toThrow(/content-type "text\/html" for https:\/\/upload\.wikimedia\.org\/.* is not an image/);
    expect(existsSync(join(dir, "arts.json"))).toBe(false);
  });

  it("refuses a download whose content-length is over the cap, naming the URL", async () => {
    const { fn } = fetchWithDownload({ contentType: "image/jpeg", contentLength: String(MAX_DOWNLOAD_BYTES + 1) });
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    await expect(
      importPhoto({ ref: "File:Arts.jpg", dir, name: "arts", provider: new CommonsProvider(fn), fetchFn: fn }),
    ).rejects.toThrow(/https:\/\/upload\.wikimedia\.org\/.* over the \d+ byte limit/);
    expect(existsSync(join(dir, "arts.json"))).toBe(false);
  });

  it("refuses a download whose actual bytes are over the cap, naming the URL", async () => {
    const { fn } = fetchWithDownload({ contentType: "image/jpeg", body: new Uint8Array(MAX_DOWNLOAD_BYTES + 1) });
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    await expect(
      importPhoto({ ref: "File:Arts.jpg", dir, name: "arts", provider: new CommonsProvider(fn), fetchFn: fn }),
    ).rejects.toThrow(/https:\/\/upload\.wikimedia\.org\/.* over the \d+ byte limit/);
    expect(existsSync(join(dir, "arts.json"))).toBe(false);
  });

  it("the library rejects a JSON whose licence was edited to a non-free one", () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    writeFileSync(join(dir, "x.webp"), "");
    writeFileSync(join(dir, "x.jpg"), "");
    const meta = {
      name: "x",
      webp: "x.webp",
      jpg: "x.jpg",
      width: 10,
      height: 10,
      description: "",
      credit: { author: "a", license: "CC BY-NC 4.0", sourceUrl: "https://c", source: "Wikimedia Commons" },
    };
    writeFileSync(join(dir, "x.json"), JSON.stringify(meta));
    expect(loadPhotos(dir).errors.join()).toContain("not a free licence");
  });

  it("the build copies the library into the feed and publishes it for follow-ups", async () => {
    const { fn } = mockFetch([page("File:Arts.jpg")], testJpeg());
    const content = mkdtempSync(join(tmpdir(), "agu-photo-thread-"));
    await importPhoto({
      ref: "File:Arts.jpg",
      dir: join(content, "photos"),
      name: "arts",
      provider: new CommonsProvider(fn),
      fetchFn: fn,
    });
    const narration =
      "[open]This is the City of Arts and Sciences in Valencia, seen from the river bed park at dusk. [zoom]Look at the opera house.";
    writeFileSync(
      join(content, "thread.json"),
      JSON.stringify([
        { title: "Valencia", narration, scenes: [{ at: "open", elements: [{ type: "photo", at: "s", src: "arts" }] }] },
      ]),
    );
    const out = join(content, "feed");
    mkdirSync(out);
    const feed = await buildThread({
      threadPath: join(content, "thread.json"),
      outDir: out,
      tts: new FakeTts(),
      urlBase: "/feed/x",
    });
    expect(existsSync(join(out, "photos/arts.webp"))).toBe(true);
    expect(existsSync(join(out, "photos/arts.jpg"))).toBe(true);
    const json = JSON.parse(readFileSync(join(out, "feed.json"), "utf8"));
    expect(json.photos.arts).toMatchObject({
      webp: "/feed/x/photos/arts.webp",
      jpg: "/feed/x/photos/arts.jpg",
      width: 2000,
      credit: { author: "Diego Delso" },
    });
    expect(feed.parts[0]!.credits).toEqual([{ photo: "arts", ...json.photos.arts.credit }]);
  });
});

describe("plain file names", () => {
  it("rejects a clip whose mp4 is a path, naming the JSON file and field", () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-clips-"));
    writeFileSync(join(dir, "x.webm"), "");
    writeFileSync(join(dir, "x.jpg"), "");
    writeFileSync(
      join(dir, "x.json"),
      JSON.stringify({
        name: "x",
        kind: "other",
        width: 10,
        height: 10,
        duration: 1,
        fps: 30,
        mp4: "../x.mp4",
        webm: "x.webm",
        poster: "x.jpg",
      }),
    );
    const errors = loadClips(dir).errors.join("\n");
    expect(errors).toContain("clips/x.json: mp4");
    expect(errors).toContain("plain file name");
    expect(loadClips(dir).clips).toEqual({});
  });

  it("rejects a photo whose webp has a backslash, naming the JSON file and field", () => {
    const dir = mkdtempSync(join(tmpdir(), "agu-photos-"));
    writeFileSync(join(dir, "p.jpg"), "");
    const meta = {
      name: "p",
      webp: "sub\\p.webp",
      jpg: "p.jpg",
      width: 10,
      height: 10,
      description: "",
      credit: { author: "a", license: "CC BY 4.0", sourceUrl: "https://c", source: "Wikimedia Commons" },
    };
    writeFileSync(join(dir, "p.json"), JSON.stringify(meta));
    const errors = loadPhotos(dir).errors.join("\n");
    expect(errors).toContain("photos/p.json: webp");
    expect(errors).toContain("plain file name");
    expect(loadPhotos(dir).photos).toEqual({});
  });
});
