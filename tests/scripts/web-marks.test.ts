import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clipEvents, labelOf, stripGraph, webSource } from "../../scripts/clip";
import {
  COOKIE_ACCEPT,
  COOKIE_REJECT,
  WEB_MARKS_SCRIPT,
  urlSegments,
  urlStripHtml,
  type WebBox,
} from "../../scripts/web-marks";

// The marks library runs in a real Chromium on a local test page (no network).
const PAGE = `<!doctype html><meta charset="utf-8"><style>
  html { scroll-behavior: smooth } body { margin: 0; font: 20px/1.4 sans-serif; width: 600px }
  .spacer { height: 1600px } .hidden { display: none }
</style>
<p class="hidden">Monday to Saturday (hidden copy)</p>
<p id="intro">The market opens <b>Monday</b> to <i>Saturday</i>, from 7.30 to 15.00 &ndash; closed on Sundays.</p>
<dl><dt>Business hours</dt><dd>Monday to Saturday</dd><dd>07:30 – 15:00</dd></dl>
<div class="spacer"></div>
<p id="far">It’s a long paragraph far below the fold that wraps over several lines because the column is only six hundred pixels wide, so its rects come in lines.</p>
<div class="spacer"></div>`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await page.addInitScript(WEB_MARKS_SCRIPT);
  // A real navigation, so the init script runs as it does in record-web.
  await page.route("http://agu.test/", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.goto("http://agu.test/");
});
afterAll(async () => browser?.close());

type Api = {
  find(t: string, n?: number): Range | null;
  lines(t: unknown): WebBox[];
  scrollTo(t: unknown, o?: object): Promise<WebBox>;
  mark(t: unknown, o?: object): { box: WebBox; ms: number };
};
const found = (text: string, nth = 0) =>
  page.evaluate(
    ([t, n]) => {
      const r = (window as unknown as { __aguWeb: Api }).__aguWeb.find(t as string, n as number);
      return r ? { text: r.toString(), id: r.startContainer.parentElement?.closest("[id]")?.id ?? null } : null;
    },
    [text, nth] as const,
  );

describe("finding an exact phrase", () => {
  it("finds text across inline elements inside a paragraph, skipping hidden copies", async () => {
    expect(await found("Monday to Saturday")).toEqual({ text: "Monday to Saturday", id: "intro" });
  });

  it("matches whitespace across block elements and typographic dashes", async () => {
    const r = await found("Monday to Saturday 07:30 - 15:00", 0);
    expect(r?.text).toBe("Monday to Saturday07:30 – 15:00");
  });

  it("takes the nth visible match, falls back to case-insensitive, and returns null when absent", async () => {
    expect((await found("Monday to Saturday", 1))?.text).toBe("Monday to Saturday");
    expect(await found("Monday to Saturday", 2)).toBeNull();
    expect((await found("business HOURS"))?.text).toBe("Business hours");
    expect((await found("It's a long paragraph"))?.text).toBe("It’s a long paragraph");
    expect(await found("Open on Sundays")).toBeNull();
  });

  it("returns one merged rect per line of a wrapped passage", async () => {
    const lines = await page.evaluate(() =>
      (window as unknown as { __aguWeb: Api }).__aguWeb.lines({
        text: "far below the fold that wraps over several lines because the column",
      }),
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.y).toBeGreaterThan(lines[i - 1]!.y);
  });
});

describe("scrolling and marking", () => {
  it("scrolls the passage near the middle despite CSS smooth scrolling, and marks it in an overlay", async () => {
    const box = await page.evaluate(() =>
      (window as unknown as { __aguWeb: Api }).__aguWeb.scrollTo({ text: "It’s a long paragraph" }),
    );
    expect(box.y + box.height / 2).toBeGreaterThan(600 * 0.3);
    expect(box.y + box.height / 2).toBeLessThan(600 * 0.55);
    const before = await page.evaluate(() => document.getElementById("far")!.getAttribute("style"));
    const res = await page.evaluate(() =>
      (window as unknown as { __aguWeb: Api }).__aguWeb.mark({ text: "It’s a long paragraph" }, { ms: 100 }),
    );
    expect(res.box.y).toBeCloseTo(box.y, 0);
    expect(res.box.width).toBeGreaterThan(100);
    await page.waitForTimeout(300);
    const layer = await page.evaluate(() => {
      const l = document.querySelector("[data-agu-marks]")!;
      const svg = l.querySelector("svg")!;
      const r = svg.getBoundingClientRect();
      return {
        n: l.children.length,
        fill: svg.querySelector("path")!.getAttribute("fill"),
        opacity: svg.querySelector("path")!.getAttribute("fill-opacity"),
        top: r.top,
        clip: getComputedStyle(svg).clipPath,
      };
    });
    expect(layer).toMatchObject({ n: 1, fill: "#E8CB6A", opacity: "0.35" });
    expect(layer.top).toBeCloseTo(res.box.y, 0);
    expect(layer.clip).toContain("inset(-4px 0px");
    expect(await page.evaluate(() => document.getElementById("far")!.getAttribute("style"))).toBe(before);
  });

  it("an unknown phrase is an error that names it", async () => {
    await expect(
      page.evaluate(() => (window as unknown as { __aguWeb: Api }).__aguWeb.mark({ text: "No such words" })),
    ).rejects.toThrow(/text not found on the page: "No such words"/);
  });
});

describe("URL strip and events", () => {
  it("the strip shows scheme, host and path, escaped", () => {
    const html = urlStripHtml("https://www.visitvalencia.com/en/central-market?a=1&b=<2>");
    expect(urlStripHtml("not a url <b>")).toContain("not a url &#60;b&#62;");
    expect(html).toContain('<span class="host">www.visitvalencia.com</span>/en/central-market?a=1&#38;b=%3C2%3E');
    expect(html).toContain('class="lock"');
    expect(urlStripHtml("http://localhost:5180/")).not.toContain('class="lock"');
  });

  it("segments follow main-frame navigations in clip seconds", () => {
    expect(urlSegments([], "https://a.test/", 100)).toEqual([{ url: "https://a.test/", from: 0 }]);
    expect(
      urlSegments(
        [
          { url: "https://a.test/x", t: 99 },
          { url: "https://a.test/x", t: 101 },
          { url: "https://b.test/", t: 103.5 },
        ],
        "https://a.test/",
        100,
      ),
    ).toEqual([
      { url: "https://a.test/x", from: 0 },
      { url: "https://b.test/", from: 3.5 },
    ]);
  });

  it("the ffmpeg graph pads a band and switches strips by time", () => {
    expect(stripGraph(56, [{ from: 0 }, { from: 2.5 }], ["scale=1920:-2", "fps=30"])).toBe(
      "[0:v]pad=iw:ih+56:0:56:color=0x101112[s0];[s0][1:v]overlay=0:0:enable='between(t,0,2.5)'[s1];" +
        "[s1][2:v]overlay=0:0:enable='gte(t,2.5)'[s2];[s2]scale=1920:-2,fps=30[v]",
    );
  });

  it("event boxes move below the strip and scale to clip px", () => {
    expect(
      clipEvents([{ label: "hours", t: 12.5, box: { x: 100, y: 200, width: 300, height: 40 } }], 10, 1.5, 28),
    ).toEqual([{ label: "hours", t: 2.5, rect: [150, 342, 450, 60] }]);
  });

  it("the web source names the site without www and the local record day", () => {
    expect(
      webSource(
        "https://www.visitvalencia.com/en/x",
        42,
        { width: 1280, height: 800 },
        false,
        new Date(2026, 10, 1, 23, 30),
      ),
    ).toEqual({
      url: "https://www.visitvalencia.com/en/x",
      site: "visitvalencia.com",
      recorded: "2026-11-01",
      urlBar: 42,
      viewport: "1280x800",
    });
  });

  it("labels and cookie button texts", () => {
    expect(labelOf("Monday to Saturday 07:30 - 15:00")).toBe("monday-to-saturday-07-30");
    expect(labelOf("De lunes a sábado")).toBe("de-lunes-a-sabado");
    for (const t of [
      "Reject all",
      "DENY",
      "Only necessary cookies",
      "Rechazar todas",
      "Solo necesarias",
      "Tout refuser",
      "Accept only necessary",
    ])
      expect(t).toMatch(COOKIE_REJECT);
    for (const t of ["Accept all", "Aceptar", "Accept all cookies"]) expect(t).not.toMatch(COOKIE_REJECT);
    expect("Accept all cookies").toMatch(COOKIE_ACCEPT);
    expect("Cookie settings").not.toMatch(COOKIE_ACCEPT);
  });
});
