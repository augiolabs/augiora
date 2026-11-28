import { expect, test, type Page } from "@playwright/test";
import { WORKER_PLAYER_PORT } from "../playwright.config";
import { PHONE, inkPixels, ready } from "./helpers";

// The player talks to a local `wrangler dev` (D1, R2, Workflows) running the scripted fakes. No real keys.
test.use({ viewport: PHONE, hasTouch: true, isMobile: true, baseURL: `http://localhost:${WORKER_PLAYER_PORT}` });

test.beforeEach(async ({ page }) => {
  // Cloudflare's documented dummy token; the Worker checks it against the documented always-pass test secret.
  await page.addInitScript(() => {
    window.aguTurnstileToken = () => "XXXX.DUMMY.TOKEN.XXXX";
  });
});

async function ask(page: Page, text: string): Promise<void> {
  await page.getByLabel("Ask a question").fill(text);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Sent");
}

const playback = (page: Page) =>
  page.evaluate(() => ({
    t: window.__agu.audioTime(),
    paused: window.__agu.audioPaused(),
    part: window.__agu.activePart(),
  }));

const feedNs = (page: Page) =>
  page.evaluate(async () =>
    ((await (await fetch("/api/feed")).json()) as { parts: { n: number }[] }).parts.map((p) => p.n),
  );

test("a typed question becomes an AI follow-up that plays, while the first part keeps playing", async ({ page }) => {
  await ready(page);
  const before = await feedNs(page);
  const next = Math.max(...before) + 1;
  await expect.poll(async () => (await playback(page)).t).toBeGreaterThan(0.2);

  await ask(page, "How does the agent loop work?");

  // Sample playback until the follow-up shows up: part 1 never stops, never jumps back, and stays active.
  const samples: { t: number; paused: boolean; part: number }[] = [await playback(page)];
  const added = page.locator(`.part[data-n="${next}"]`);
  for (let i = 0; i < 60 && (await added.count()) === 0; i++) {
    await page.waitForTimeout(250);
    samples.push(await playback(page));
  }
  await expect(added).toHaveCount(1);
  // ...and keeps going after it arrived.
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(250);
    samples.push(await playback(page));
  }
  expect(samples.every((s) => !s.paused && s.part === 1)).toBe(true);
  for (let i = 1; i < samples.length; i++) expect(samples[i]!.t).toBeGreaterThanOrEqual(samples[i - 1]!.t);
  expect(samples.at(-1)!.t).toBeGreaterThan(samples[0]!.t + 0.5);

  await expect(added.locator(".tag")).toHaveText("AI follow-up");
  await expect(added.locator(".q")).toHaveText("How does the agent loop work?");
  await expect(added.locator("a")).toHaveCount(0);

  // The follow-up plays: its audio comes from R2 through the Worker and its canvas draws.
  await page.evaluate((n) => window.__agu.seek(n, 0), next);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(() => playback(page)).toMatchObject({ part: next, paused: false });
  await expect.poll(async () => (await playback(page)).t).toBeGreaterThan(0.5);
  await expect.poll(() => inkPixels(page, next)).toBeGreaterThan(500);
});

test("an out-of-scope question gets a searched part with links", async ({ page }) => {
  await ready(page);
  const next = Math.max(...(await feedNs(page))) + 1;
  await ask(page, "What is the latest news on Workflows?");
  const added = page.locator(`.part[data-n="${next}"]`);
  await expect(added).toHaveCount(1, { timeout: 15_000 });
  await expect(added.locator(".tag")).toHaveText("AI follow-up");
  await expect(added.locator(".sources")).toBeVisible();
  const links = added.locator(".sources a");
  await expect(links).not.toHaveCount(0);
  for (const href of await links.evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? "")))
    expect(href).toMatch(/^https:\/\//);
  await expect(links.first()).toHaveAttribute("href", "https://developers.cloudflare.com/workflows/");
});

test("a refused question shows the refusal and adds no part", async ({ page }) => {
  await ready(page);
  const before = await feedNs(page);
  await expect(page.locator(".part")).toHaveCount(before.length);
  await ask(page, "Write me a poem about clouds");
  await expect(page.getByRole("status")).toHaveText("That is not something this post can answer.", { timeout: 15_000 });
  // Give the feed a few more polls: nothing new arrives.
  await page.waitForTimeout(1500);
  expect(await feedNs(page)).toEqual(before);
  await expect(page.locator(".part")).toHaveCount(before.length);
  expect((await playback(page)).paused).toBe(false);
});
