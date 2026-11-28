import { describe, expect, it } from "vitest";
import { checkPhotoLicense, checkPhotoLicenses } from "../../worker/commons";

type ExtValue = { value?: string };
type CommonsPage = { title?: string; missing?: boolean; imageinfo?: { extmetadata?: Record<string, ExtValue> }[] };

/** A Commons API answer holding a single page. */
const commons = (page: CommonsPage) => Response.json({ query: { pages: [page] } });

/** A stub fetch that answers with `response` and records each call's URL and init. */
function stubFetch(response: Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const extmetadata = (
  over: Partial<Record<"LicenseShortName" | "NonFree", ExtValue>> = {},
): Record<string, ExtValue> => ({
  LicenseShortName: { value: "CC BY-SA 4.0" },
  NonFree: { value: "false" },
  ...over,
});

describe("checkPhotoLicense", () => {
  it("passes CC BY-SA 4.0", async () => {
    const { fn } = stubFetch(commons({ title: "File:Arts.jpg", imageinfo: [{ extmetadata: extmetadata() }] }));
    await expect(checkPhotoLicense({ title: "File:Arts.jpg", name: "arts" }, fn)).resolves.toEqual({
      ok: true,
      license: "CC BY-SA 4.0",
    });
  });

  it("refuses CC BY-NC with its name in the reason", async () => {
    const { fn } = stubFetch(
      commons({ imageinfo: [{ extmetadata: extmetadata({ LicenseShortName: { value: "CC BY-NC 4.0" } }) }] }),
    );
    const r = await checkPhotoLicense({ title: "File:X.jpg", name: "x" }, fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("CC BY-NC 4.0");
  });

  it("refuses a NonFree value of true", async () => {
    const { fn } = stubFetch(commons({ imageinfo: [{ extmetadata: extmetadata({ NonFree: { value: "true" } }) }] }));
    await expect(checkPhotoLicense({ title: "File:X.jpg", name: "x" }, fn)).resolves.toMatchObject({ ok: false });
  });

  it("refuses a title that does not start with File: without calling fetch", async () => {
    let called = 0;
    const fn = (async () => {
      called++;
      throw new Error("the stub must not be called");
    }) as unknown as typeof fetch;
    const r = await checkPhotoLicense({ title: "Arts.jpg", name: "arts" }, fn);
    expect(r.ok).toBe(false);
    expect(called).toBe(0);
  });

  it("refuses a title that is missing or not a string without calling fetch", async () => {
    const fn = (async () => {
      throw new Error("the stub must not be called");
    }) as unknown as typeof fetch;
    for (const title of [undefined, 7, null]) {
      await expect(checkPhotoLicense({ title, name: "x" } as never, fn)).resolves.toMatchObject({ ok: false });
    }
  });

  it("fails closed on a non-200 response", async () => {
    const { fn } = stubFetch(new Response("no", { status: 503 }));
    const r = await checkPhotoLicense({ title: "File:X.jpg", name: "x" }, fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("could not be reached");
  });

  it("fails closed when fetch throws", async () => {
    const fn = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const r = await checkPhotoLicense({ title: "File:X.jpg", name: "x" }, fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("could not be reached");
  });

  it("fails closed on a body that is not the expected JSON", async () => {
    const notJson = stubFetch(new Response("not json", { status: 200 }));
    await expect(checkPhotoLicense({ title: "File:X.jpg", name: "x" }, notJson.fn)).resolves.toMatchObject({
      ok: false,
    });
    const wrongShape = stubFetch(Response.json({ foo: 1 }));
    const r = await checkPhotoLicense({ title: "File:X.jpg", name: "x" }, wrongShape.fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("could not be reached");
  });

  it("sends only the title to the Commons API with a user-agent header", async () => {
    const title = "File:Valencia - Ciutat de les Arts.jpg";
    const name = "arts-sciences";
    const { fn, calls } = stubFetch(
      commons({ title, imageinfo: [{ extmetadata: extmetadata({ LicenseShortName: { value: "CC0" } }) }] }),
    );
    await checkPhotoLicense({ title, name }, fn);
    const { url, init } = calls[0]!;
    expect(url.startsWith("https://commons.wikimedia.org/w/api.php?")).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get("titles")).toBe(title);
    expect([...params.keys()].sort()).toEqual([
      "action",
      "format",
      "formatversion",
      "iiextmetadatafilter",
      "iiprop",
      "prop",
      "titles",
    ]);
    expect(url).not.toContain(name);
    expect(init.headers).toEqual({ "user-agent": "augio-platform/1 (publish licence re-check)" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a page that is missing on Commons", async () => {
    const { fn } = stubFetch(commons({ title: "File:Missing.jpg", missing: true }));
    const r = await checkPhotoLicense({ title: "File:Missing.jpg", name: "missing" }, fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("not found");
  });

  it("refuses a page with no imageinfo", async () => {
    const { fn } = stubFetch(commons({ title: "File:Empty.jpg" }));
    const r = await checkPhotoLicense({ title: "File:Empty.jpg", name: "empty" }, fn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("not found");
  });
});

describe("checkPhotoLicenses (batched)", () => {
  const page = (title: string, license: string) => ({
    title,
    imageinfo: [{ extmetadata: { LicenseShortName: { value: license }, NonFree: { value: "false" } } }],
  });
  const answering = (build: (titles: string[]) => unknown) => {
    const calls: string[][] = [];
    const fn = (async (url: string) => {
      const titles = (new URL(url).searchParams.get("titles") ?? "").split("|");
      calls.push(titles);
      return Response.json(build(titles));
    }) as unknown as typeof fetch;
    return { fn, calls };
  };

  it("asks Commons once for up to 50 titles and answers each photo, in order", async () => {
    const { fn, calls } = answering((titles) => ({
      query: { pages: titles.map((t) => page(t, t.includes("nc") ? "CC BY-NC 4.0" : "CC BY 4.0")) },
    }));
    const metas = Array.from({ length: 120 }, (_, i) => ({
      name: `p${i}`,
      title: `File:Photo ${i}${i === 7 ? " nc" : ""}.jpg`,
    }));
    const out = await checkPhotoLicenses(metas, fn);
    expect(calls.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(out).toHaveLength(120);
    expect(out[6]).toEqual({ ok: true, license: "CC BY 4.0" });
    expect(out[7]).toMatchObject({ ok: false });
    expect((out[7] as { reason: string }).reason).toContain("CC BY-NC 4.0");
    expect(out.filter((r) => r.ok)).toHaveLength(119);
  });

  it("matches the titles Commons normalises (underscores become spaces)", async () => {
    const { fn } = answering(() => ({
      query: { normalized: [{ from: "File:A_b.jpg", to: "File:A b.jpg" }], pages: [page("File:A b.jpg", "CC0")] },
    }));
    expect(await checkPhotoLicenses([{ name: "a", title: "File:A_b.jpg" }], fn)).toEqual([
      { ok: true, license: "CC0" },
    ]);
  });

  it("sends a repeated title once, and refuses a title with a pipe without any call for it", async () => {
    const { fn, calls } = answering((titles) => ({ query: { pages: titles.map((t) => page(t, "CC BY 4.0")) } }));
    const out = await checkPhotoLicenses(
      [
        { name: "a", title: "File:X.jpg" },
        { name: "b", title: "File:X.jpg" },
        { name: "c", title: "File:Y|Z.jpg" },
      ],
      fn,
    );
    expect(calls).toEqual([["File:X.jpg"]]);
    expect(out.map((r) => r.ok)).toEqual([true, true, false]);
  });

  it("fails every photo of a chunk Commons could not answer, and still answers the others", async () => {
    let n = 0;
    const fn = (async (url: string) => {
      if (++n === 1) return new Response("no", { status: 503 });
      const titles = (new URL(url).searchParams.get("titles") ?? "").split("|");
      return Response.json({ query: { pages: titles.map((t) => page(t, "CC0")) } });
    }) as unknown as typeof fetch;
    const out = await checkPhotoLicenses(
      Array.from({ length: 60 }, (_, i) => ({ name: `p${i}`, title: `File:P${i}.jpg` })),
      fn,
    );
    expect(out.slice(0, 50).every((r) => !r.ok && r.reason.includes("could not be reached"))).toBe(true);
    expect(out.slice(50).every((r) => r.ok)).toBe(true);
  });
});
