import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { PHONE, ready } from "./helpers";

// The plain Vite dev server (feed stand-in, DEV dummy token); /api/config, /api/ask and the
// Turnstile script never leave the browser: page.route answers all of them.
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

type Feed = { version: number; parts: Record<string, unknown>[] };
const feed = (): Feed => JSON.parse(readFileSync("public/feed/feed.json", "utf8"));

/** A stand-in for challenges.cloudflare.com: render stores its params, execute answers with the token in a microtask. */
const STUB_SCRIPT = `
window.turnstile = {
  params: null,
  render(container, params) { this.params = params; return "w1"; },
  execute(id) { Promise.resolve().then(() => this.params.callback("stub-token")); },
  reset(id) {},
  remove(id) {},
};
`;

/** Records the headers of every POST /api/ask, answered 202 without an id so no follow-up polling starts. */
function recordAsks(page: Page): Record<string, string>[] {
  const reqs: Record<string, string>[] = [];
  void page.route("**/api/ask", (route) => {
    reqs.push(route.request().headers());
    return route.fulfill({ status: 202, body: "{}" });
  });
  return reqs;
}

test("a question carries the token the configured Turnstile widget supplies", async ({ page }) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/config", (route) => route.fulfill({ json: { turnstileSiteKey: "test-key" } }));
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) =>
    route.fulfill({ contentType: "application/javascript", body: STUB_SCRIPT }),
  );
  const reqs = recordAsks(page);
  await ready(page);
  await page.getByLabel("Ask a question").fill("How does the agent loop work?");
  await page.keyboard.press("Enter");
  await expect.poll(() => reqs.length).toBe(1);
  expect(reqs[0]!["x-turnstile-token"]).toBe("stub-token");
  await expect(page.getByRole("status")).toContainText("Sent");
});

test("with no site key and no hook, dev sends the dummy token without loading the script", async ({ page }) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/config", (route) => route.fulfill({ json: {} }));
  let scriptLoads = 0;
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) => {
    scriptLoads++;
    return route.fulfill({ status: 404, body: "" });
  });
  const reqs = recordAsks(page);
  await ready(page);
  await page.getByLabel("Ask a question").fill("What is the latest news on Workflows?");
  await page.keyboard.press("Enter");
  await expect.poll(() => reqs.length).toBe(1);
  expect(reqs[0]!["x-turnstile-token"]).toBe("XXXX.DUMMY.TOKEN.XXXX");
  expect(scriptLoads).toBe(0);
  await expect(page.getByRole("status")).toContainText("Sent");
});
