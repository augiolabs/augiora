import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { DESKTOP, PHONE, ready } from "./helpers";

mkdirSync(".superpowers/shots", { recursive: true });

/** The moment of a part where the most elements are fully visible. */
async function busiestSecond(page: import("@playwright/test").Page, i: number): Promise<number> {
  return page.evaluate((i) => {
    const p = window.__agu.parts()[i]!;
    let best = 0,
      bestCount = -1;
    for (let t = 1; t < p.durationSec - 0.5; t += 0.25) {
      const n = p.elements.filter((e) => t >= e.t0 + 0.3 && t < e.t1 - 0.3).length;
      if (n > bestCount) {
        bestCount = n;
        best = t;
      }
    }
    return best;
  }, i);
}

test.describe("phone shots", () => {
  test.use({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  for (const n of [1, 2, 3]) {
    test(`part ${n}`, async ({ page }) => {
      await ready(page);
      const t = await busiestSecond(page, n - 1);
      await page.evaluate(([n, t]) => window.__agu.seek(n!, t!), [n, t]);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `.superpowers/shots/phone-part-${n}.png` });
      expect(t).toBeGreaterThan(0);
    });
  }
});

test.describe("phone question shot", () => {
  test.use({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  test("part 1 at the pause", async ({ page }) => {
    await ready(page);
    const t = await page.evaluate(() => window.__agu.parts()[0]!.pauses[0]!);
    await page.evaluate((t) => window.__agu.seek(1, t - 0.02), t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: ".superpowers/shots/phone-part-1-question.png" });
  });
});

test.describe("desktop shot", () => {
  test.use({ viewport: DESKTOP });
  test("part 1", async ({ page }) => {
    await ready(page);
    const t = await busiestSecond(page, 0);
    await page.evaluate((t) => window.__agu.seek(1, t), t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: ".superpowers/shots/desktop-part-1.png" });
  });
});
