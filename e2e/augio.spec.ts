import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { PHONE, ready } from "./helpers";

// The Vite dev server serves the page; the platform API under /api/a/ is a page.route stand-in, like
// turnstile.spec's /api mocks. No site key, so dev's dummy Turnstile token flows without any script load.
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

type Feed = { version: number; parts: Record<string, unknown>[] };
const feed = (): Feed => JSON.parse(readFileSync("public/feed/feed.json", "utf8"));

/** A session token as the Worker mints it: s1.<sid>.<expEpochSec>.<sig>, good for 30 days. */
const sessionToken = (): string => `s1.sid.${Math.floor(Date.now() / 1000) + 30 * 86400}.sig`;

type AskCall = { url: string; method: string; headers: Record<string, string> };

/** The augio API for /fuszti/stand-in: the document, the feed, the session mint and the ask endpoint. */
async function mockAugio(
  page: Page,
): Promise<{ sessions: string[]; sessionReqs: Record<string, string>[]; asks: AskCall[] }> {
  const parts = feed().parts;
  const sessions: string[] = [];
  const sessionReqs: Record<string, string>[] = [];
  const asks: AskCall[] = [];
  await page.route("**/api/a/fuszti/stand-in", (route) =>
    route.fulfill({
      json: { config: { title: "Stand-in", language: "en", version: 1, creator: "Fuszti" }, parts, photos: {} },
    }),
  );
  await page.route("**/api/a/fuszti/stand-in/feed", (route) => route.fulfill({ json: { parts } }));
  await page.route("**/api/a/fuszti/stand-in/session", (route) => {
    sessionReqs.push(route.request().headers());
    const token = sessionToken();
    sessions.push(token);
    return route.fulfill({ json: { token } });
  });
  await page.route("**/api/a/fuszti/stand-in/ask", (route) => {
    const req = route.request();
    asks.push({ url: req.url(), method: req.method(), headers: req.headers() });
    return route.fulfill({ status: 202, body: "{}" }); // no id: no follow-up polling starts
  });
  await page.route("**/api/config", (route) => route.fulfill({ json: { turnstileSiteKey: "" } }));
  return { sessions, sessionReqs, asks };
}

test("a /<handle>/<slug> page opens one augio with one private session outliving a reload", async ({ page }) => {
  const { sessions, sessionReqs, asks } = await mockAugio(page);
  let feedLoads = 0;
  await page.route("**/api/feed", (route) => {
    feedLoads++;
    return route.fulfill({ status: 404, body: "{}" });
  });

  // ?poll= must not count as ?feed=: the augio document, not the legacy feed, loads the page.
  await ready(page, "/fuszti/stand-in?poll=500");
  await expect(page).toHaveTitle("Stand-in");

  await page.getByLabel("Ask a question").fill("What does the setup skip?");
  await page.keyboard.press("Enter");
  await expect.poll(() => asks.length).toBe(1);
  expect(asks[0]!.method).toBe("POST");
  expect(asks[0]!.url).toContain("/api/a/fuszti/stand-in/ask");
  expect(asks[0]!.headers["x-agu-session"]).toBe(sessions[0]);
  expect(asks[0]!.headers["x-turnstile-token"]).toBe("XXXX.DUMMY.TOKEN.XXXX");
  expect(sessionReqs[0]!["x-turnstile-token"]).toBe("XXXX.DUMMY.TOKEN.XXXX");
  expect(sessions).toHaveLength(1);

  // A reload keeps the stored session: the second question mints nothing.
  await page.reload();
  await page.waitForFunction(() => window.__agu && window.__agu.parts().length > 0);
  await page.waitForSelector('.part[data-n="1"] canvas:not(.unplayed)');
  await page.getByLabel("Ask a question").fill("And the agent loop?");
  await page.keyboard.press("Enter");
  await expect.poll(() => asks.length).toBe(2);
  expect(asks[1]!.headers["x-agu-session"]).toBe(sessions[0]);
  expect(sessions).toHaveLength(1);
  expect(feedLoads).toBe(0); // the augio page never touches the legacy feed
});

test("/ stays the legacy page: /api/feed loads it and no /api/a/ request is ever made", async ({ page }) => {
  await page.route("**/api/feed", (route) => route.fulfill({ json: feed() }));
  await page.route("**/api/config", (route) => route.fulfill({ json: { turnstileSiteKey: "" } }));
  const asks: AskCall[] = [];
  await page.route("**/api/ask", (route) => {
    const req = route.request();
    asks.push({ url: req.url(), method: req.method(), headers: req.headers() });
    return route.fulfill({ status: 202, body: "{}" });
  });
  const augioUrls: string[] = [];
  await page.route("**/api/a/**", (route) => {
    augioUrls.push(route.request().url());
    return route.fulfill({ status: 404, body: "{}" });
  });

  await ready(page); // "/" with the default ?poll=500
  await page.getByLabel("Ask a question").fill("Still the one augio?");
  await page.keyboard.press("Enter");
  await expect.poll(() => asks.length).toBe(1);
  expect(asks[0]!.method).toBe("POST");
  expect(asks[0]!.url).toContain("/api/ask");
  expect(asks[0]!.headers["x-agu-session"]).toBeUndefined();
  expect(augioUrls).toEqual([]);
});

test("an augio page does not poll while idle, and loads its answer once the question is done", async ({ page }) => {
  const main = feed().parts;
  const answer = {
    ...main[0]!,
    n: main.length + 1,
    kind: "followup",
    title: "Answer to the question",
    followup: { question: "Why?", research: false, sources: [] },
  };
  let answered = false;
  let feedLoads = 0;
  await page.route("**/api/config", (route) => route.fulfill({ json: { turnstileSiteKey: "" } }));
  await page.route("**/api/a/fuszti/stand-in", (route) =>
    route.fulfill({
      json: { config: { title: "Stand-in", language: "en", version: 1, creator: "Fuszti" }, parts: main, photos: {} },
    }),
  );
  await page.route("**/api/a/fuszti/stand-in/feed", (route) => {
    feedLoads++;
    return route.fulfill({ json: { parts: answered ? [...main, answer] : main } });
  });
  await page.route("**/api/a/fuszti/stand-in/session", (route) => route.fulfill({ json: { token: sessionToken() } }));
  await page.route("**/api/a/fuszti/stand-in/ask", (route) => route.fulfill({ status: 202, json: { id: "q1" } }));
  await page.route("**/api/a/fuszti/stand-in/ask/q1", (route) => {
    answered = true;
    return route.fulfill({ json: { id: "q1", status: "done", part: main.length + 1 } });
  });

  await ready(page, "/fuszti/stand-in?poll=200");
  await page.waitForTimeout(1500); // seven poll intervals: a polling player would have asked the feed several times
  expect(feedLoads).toBe(0);

  await page.getByLabel("Ask a question").fill("Why?");
  await page.keyboard.press("Enter");
  await page.waitForSelector(`.part[data-n="${main.length + 1}"]`, { timeout: 10_000 });
  expect(feedLoads).toBeGreaterThan(0);
  const loadsAfterAnswer = feedLoads;
  await page.waitForTimeout(1000);
  expect(feedLoads).toBe(loadsAfterAnswer); // and it stops polling again
});
