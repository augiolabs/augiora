import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { DESKTOP, PHONE, inkPixels, ready } from "./helpers";

type Feed = { version: number; parts: Record<string, unknown>[] };
const feed = (): Feed => JSON.parse(readFileSync("public/feed/feed.json", "utf8"));

test.describe("phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("draws the first part with non-blank pixels, filling the phone width", async ({ page }) => {
    await ready(page);
    await expect.poll(() => inkPixels(page)).toBeGreaterThan(500);
    const box = (await page.locator('.part[data-n="1"] canvas').boundingBox())!;
    expect(box.width).toBeCloseTo(PHONE.width, 0);
    expect(box.height).toBeGreaterThan(600);
    const doc = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
    }));
    expect(doc.w).toBeLessThanOrEqual(PHONE.width);
    expect(doc.h).toBeLessThanOrEqual(PHONE.height);
  });

  test("a new part appears while the first keeps playing", async ({ page }) => {
    let calls = 0;
    await page.route("**/api/feed", async (route) => {
      calls++;
      const f = feed();
      if (calls > 2) {
        f.parts = [
          ...f.parts,
          {
            ...f.parts[0],
            n: 4,
            kind: "followup",
            title: "A follow-up",
            pauses: [],
            followup: {
              question: "Why not sudo?",
              research: true,
              sources: [
                { title: "bad link", url: "javascript:alert(1)" },
                { title: "npm docs", url: "https://docs.npmjs.com/" },
              ],
            },
          },
        ];
      }
      await route.fulfill({ json: f });
    });
    await ready(page);
    await expect(page.locator(".part")).toHaveCount(3);
    const t0 = await page.evaluate(() => window.__agu.audioTime());
    await expect(page.locator('.part[data-n="4"]')).toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('.part[data-n="4"] .tag')).toHaveText("AI follow-up");
    await expect(page.locator('.part[data-n="4"] a')).toHaveCount(1);
    await expect(page.locator('.part[data-n="4"] a')).toHaveAttribute("href", "https://docs.npmjs.com/");
    await expect(page.locator('.part[data-n="4"] .sources')).toContainText("bad link");
    const t1 = await page.evaluate(() => window.__agu.audioTime());
    expect(t1).toBeGreaterThan(t0 + 0.5);
    expect(await page.evaluate(() => window.__agu.audioPaused())).toBe(false);
    expect(await page.evaluate(() => window.__agu.activePart())).toBe(1);
    await expect(page.locator(".disclosure").first()).toContainText("AI");
  });

  test("a blocked play() shows a play button that starts the narration", async ({ page }) => {
    await page.addInitScript(() => {
      const real = HTMLMediaElement.prototype.play;
      let blocked = true;
      HTMLMediaElement.prototype.play = function () {
        if (blocked) {
          blocked = false;
          return Promise.reject(new DOMException("blocked", "NotAllowedError"));
        }
        return real.call(this);
      };
    });
    await ready(page);
    const overlay = page.getByTestId("play-overlay").first();
    await expect(overlay).toBeVisible();
    expect(await page.evaluate(() => window.__agu.audioPaused())).toBe(true);
    await overlay.tap();
    await expect(overlay).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.__agu.audioTime())).toBeGreaterThan(0.3);
  });

  test("narration still plays when the CORS-mode load fails", async ({ page }) => {
    let hits = 0;
    await page.route("**/feed/part-1.wav", (route) => (hits++ === 0 ? route.abort() : route.continue()));
    await ready(page);
    await expect.poll(() => page.evaluate(() => window.__agu.audioTime()), { timeout: 6000 }).toBeGreaterThan(0.5);
    expect(hits).toBeGreaterThan(1);
  });

  test("a 429 from /api/ask shows Back tomorrow and playback continues", async ({ page }) => {
    await page.route("**/api/ask", (route) => route.fulfill({ status: 429, body: "{}" }));
    await ready(page);
    await page.getByLabel("Ask a question").fill("why?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Back tomorrow");
    const t0 = await page.evaluate(() => window.__agu.audioTime());
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.__agu.audioTime())).toBeGreaterThan(t0 + 0.4);
  });

  test("typed questions post {text} with the part and second", async ({ page }) => {
    const reqs: { body: string | null; headers: Record<string, string> }[] = [];
    await page.route("**/api/ask", (route) => {
      reqs.push({ body: route.request().postData(), headers: route.request().headers() });
      return route.fulfill({ status: 202, body: "{}" });
    });
    await ready(page);
    await page.getByLabel("Ask a question").fill("what is sudo?");
    await page.keyboard.press("Enter");
    await expect.poll(() => reqs.length).toBe(1);
    expect(JSON.parse(reqs[0]!.body!)).toEqual({ text: "what is sudo?" });
    expect(reqs[0]!.headers["x-agu-part"]).toBe("1");
    expect(Number(reqs[0]!.headers["x-agu-second"])).toBeGreaterThanOrEqual(0);
    await expect(page.getByRole("status")).toContainText("Sent");
  });

  const recordAsks = (page: import("@playwright/test").Page) => {
    const reqs: { len: number; type: string }[] = [];
    void page.route("**/api/ask", (route) => {
      reqs.push({
        len: route.request().postDataBuffer()?.length ?? 0,
        type: route.request().headers()["content-type"] ?? "",
      });
      return route.fulfill({ status: 202, body: "{}" });
    });
    return reqs;
  };
  const micBtn = (page: import("@playwright/test").Page) => page.getByRole("button", { name: "Microphone" });

  test("mic on: a pause records and play sends the audio question", async ({ page, context }) => {
    await context.grantPermissions(["microphone"]);
    const reqs = recordAsks(page);
    await ready(page);
    await micBtn(page).click();
    await expect(micBtn(page)).toHaveAttribute("aria-pressed", "true");
    await expect(micBtn(page)).toHaveText("Mic on");
    await expect(page.getByRole("status")).toHaveText("Mic on · pause to speak");
    expect(await page.evaluate(() => window.__agu.audioPaused())).toBe(false);
    // Space pauses (focus off the button, as for a viewer watching).
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Space");
    await expect(page.getByRole("status")).toHaveText("Listening… press play to send");
    expect(await page.evaluate(() => window.__agu.audioPaused())).toBe(true);
    await page.waitForTimeout(1200);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => reqs.length).toBe(1);
    expect(reqs[0]!.type).toMatch(/^audio\//);
    expect(reqs[0]!.len).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => window.__agu.audioPaused())).toBe(false);
    await expect(page.getByRole("status")).toContainText("Sent");
    // The mic stays on: the next pause listens again.
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Listening… press play to send");
  });

  test("a pause without the mic sends nothing", async ({ page, context }) => {
    await context.grantPermissions(["microphone"]);
    const reqs = recordAsks(page);
    await ready(page);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.waitForTimeout(1200);
    await expect(page.locator("#status")).not.toContainText("Listening");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__agu.audioPaused())).toBe(false);
    await page.waitForTimeout(800);
    expect(reqs).toHaveLength(0);
  });

  test("turning the mic off while recording cancels without sending", async ({ page, context }) => {
    await context.grantPermissions(["microphone"]);
    const reqs = recordAsks(page);
    await ready(page);
    await micBtn(page).click();
    await expect(page.getByRole("status")).toHaveText("Mic on · pause to speak");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Listening… press play to send");
    await page.waitForTimeout(1200);
    await micBtn(page).click();
    await expect(micBtn(page)).toHaveAttribute("aria-pressed", "false");
    await expect(micBtn(page)).toHaveText("Mic off");
    await expect(page.locator("#status")).toHaveText("");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__agu.audioPaused())).toBe(false);
    await page.waitForTimeout(800);
    expect(reqs).toHaveLength(0);
  });

  test("no microphone access falls back to typing", async ({ page, context }) => {
    await context.grantPermissions([]);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    });
    await ready(page);
    await micBtn(page).click();
    await expect(page.getByRole("status")).toContainText("Type your question");
    await expect(page.getByLabel("Ask a question")).toBeFocused();
    await expect(micBtn(page)).toHaveAttribute("aria-pressed", "false");
    expect(await page.evaluate(() => window.__agu.audioPaused())).toBe(false);
  });

  test("stops after asking the question and shows it", async ({ page }) => {
    await ready(page);
    const pause = await page.evaluate(() => window.__agu.parts()[0]!.pauses[0]!);
    await page.evaluate((t) => window.__agu.seek(1, t - 1), pause);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(page.getByTestId("play-overlay").first()).toBeVisible({ timeout: 5000 });
    const { t, paused } = await page.evaluate(() => ({
      t: window.__agu.audioTime(),
      paused: window.__agu.audioPaused(),
    }));
    expect(paused).toBe(true);
    expect(Math.abs(t - pause)).toBeLessThan(0.1);
    const shown = await page.evaluate((t) => {
      const ops = window.__agu.ops(0, t) as { type: string; text?: string; opacity: number }[];
      return ops.some((o) => o.type === "text" && o.text === "Why not just use sudo?" && o.opacity === 1);
    }, pause);
    expect(shown).toBe(true);
    await page.getByTestId("play-overlay").first().click();
    await expect.poll(() => page.evaluate(() => window.__agu.audioTime())).toBeGreaterThan(pause + 0.3);
  });

  test("moves on to the next part when one ends", async ({ page }) => {
    await ready(page);
    const dur = await page.evaluate(() => window.__agu.parts()[1]!.durationSec);
    await page.evaluate((d) => window.__agu.seek(2, d - 1), dur);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__agu.activePart()), { timeout: 5000 }).toBe(3);
    await expect.poll(() => page.evaluate(() => window.__agu.audioTime())).toBeGreaterThan(0.2);
  });

  test("text stays inside the drawing area with the real fonts", async ({ page }) => {
    await ready(page);
    const bad = await page.evaluate(() => {
      const probe = document.createElement("canvas").getContext("2d")!;
      const out: string[] = [];
      const parts = window.__agu.parts();
      parts.forEach((p, i) => {
        const seen = new Set<string>();
        for (let t = 0; t < p.durationSec; t += 0.4) {
          for (const o of window.__agu.ops(i, t) as Record<string, any>[]) {
            const key = `${o.type}|${o.text ?? ""}|${o.x ?? ""}|${o.y ?? ""}|${o.w ?? ""}`;
            if (seen.has(key)) continue;
            seen.add(key);
            if (o.type === "text" && o.y > 180 && o.y < 1600) {
              probe.font = o.font;
              probe.letterSpacing = `${o.letterSpacing ?? 0}px`;
              const w = probe.measureText(o.text).width;
              const left = o.align === "center" ? o.x - w / 2 : o.align === "right" ? o.x - w : o.x;
              if (left < 59 || left + w > 1021)
                out.push(`part ${p.n}: "${o.text}" spans ${Math.round(left)}-${Math.round(left + w)}`);
            }
            if (o.type === "rect" && o.x + o.w > 1021) out.push(`part ${p.n}: rect ends at ${o.x + o.w}`);
          }
        }
      });
      return out;
    });
    expect(bad).toEqual([]);
  });
});

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("keeps a centred 9:16 canvas on the board colour", async ({ page }) => {
    await ready(page);
    const box = (await page.locator('.part[data-n="1"] canvas').boundingBox())!;
    // object-fit: contain, so the visible picture is the 9:16 box inside the element
    const w = Math.min(box.width, (box.height * 9) / 16);
    const h = (w * 16) / 9;
    expect(w / h).toBeCloseTo(9 / 16, 2);
    expect(box.x + box.width / 2).toBeCloseTo(DESKTOP.width / 2, 0);
    expect(h).toBeGreaterThan(DESKTOP.height * 0.6);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(16, 17, 18)");
  });
});
