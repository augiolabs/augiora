import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { uploadVersion } from "../scripts/publish";
import { parseNarration } from "../src/scene/narration";
import { DEFAULT_THEME, type Theme } from "../src/theme/validate";
import { FakeTts } from "../src/tts/fake";
import { contentTypeFor, type VersionFile } from "../worker/augio";
import { textSha256 } from "../worker/replay-tts";
import { E2E_STATE, WORKER_PLAYER_PORT, WORKER_PORT } from "../playwright.config";
import { PHONE } from "./helpers";

/**
 * Publish against the Worker this suite already boots (playwright.config's wrangler dev), through the
 * same upload the creator CLI uses. A theme the validator accepts becomes a live augio; an off-menu
 * font, a 4.4:1 ink and a missing avatar each come back as the Worker's 422, in the CLI's own words.
 */
const API = `http://127.0.0.1:${WORKER_PORT}`;
const HANDLE = "theme-e2e";
const NARRATION = "[a]A short sentence for the test.";
const VOICE = { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" };
// A fixed local token. The database is wiped at the start of every run, and this secret is never a real one.
const TOKEN_ID = "a11ce0e2e0000001";
const TOKEN_SECRET = "ab".repeat(32);
const TOKEN = `augio_${TOKEN_ID}_${TOKEN_SECRET}`;

test.use({ viewport: PHONE, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 120_000 });

test.beforeAll(() => {
  // The dev server is already up on E2E_STATE. The same wrangler writes the creator into that D1.
  // OR IGNORE so a restarted worker can seed again without a new token.
  const hash = createHash("sha256").update(TOKEN_SECRET).digest("hex");
  const sql = [
    `INSERT OR IGNORE INTO creators (id, handle, name) VALUES ('c0ffeec0ffee0001', '${HANDLE}', 'Theme')`,
    `INSERT OR IGNORE INTO api_tokens (id, creator_id, description, secret_hash, scopes, expires_at, created_by) VALUES ('${TOKEN_ID}', 'c0ffeec0ffee0001', 'e2e', '${hash}', '["publish","read"]', '2030-01-01T00:00:00.000Z', 'admin')`,
  ].join("; ");
  execFileSync("npx", ["wrangler", "d1", "execute", "agu", "--local", "--persist-to", E2E_STATE, "--command", sql], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

const enc = (s: string) => new TextEncoder().encode(s);

/** One tiny version: the theme under test, one part, and the fake voice's speech for that part. */
async function versionFiles(theme: unknown): Promise<Map<string, Uint8Array>> {
  const spoken = parseNarration(NARRATION).spoken;
  const r = await new FakeTts().synthesize(spoken);
  const files = new Map<string, Uint8Array>();
  files.set("augio.json", enc(JSON.stringify({ title: "Themed", language: "en", voice: VOICE, theme })));
  files.set(
    "thread.json",
    enc(JSON.stringify([{ title: "Hello", narration: NARRATION, scenes: [{ at: "a", elements: [] }] }])),
  );
  files.set(
    "speech/part-1.json",
    enc(
      JSON.stringify({
        textSha256: await textSha256(spoken),
        mime: r.mime,
        durationSec: r.durationSec,
        words: r.words,
        audio: "audio/part-1.wav",
      }),
    ),
  );
  files.set("audio/part-1.wav", r.audio);
  return files;
}

function manifestOf(files: Map<string, Uint8Array>): { files: VersionFile[] } {
  return {
    files: [...files].map(([path, bytes]) => ({
      path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      contentType: contentTypeFor(path)!,
    })),
  };
}

async function publish(slug: string, theme: unknown): Promise<{ link: string }> {
  const files = await versionFiles(theme);
  return uploadVersion({ api: API, token: TOKEN, slug, version: 1, files, manifest: manifestOf(files) });
}

/** The CLI's message when the Worker refuses, or "" when the publish succeeds. The message is the Worker's own words. */
async function refusal(slug: string, theme: unknown): Promise<string> {
  try {
    await publish(slug, theme);
    return "";
  } catch (e) {
    const msg = (e as Error).message;
    console.log(msg);
    return msg;
  }
}

test("a valid theme publishes and the augio opens", async ({ page }) => {
  const published = await publish("ok-theme", DEFAULT_THEME);
  expect(published.link).toBe(`/${HANDLE}/ok-theme`);

  const live = await fetch(`${API}/api/a/${HANDLE}/ok-theme`);
  expect(live.status).toBe(200);
  const doc = (await live.json()) as { config: { title: string }; parts: unknown[] };
  expect(doc.config.title).toBe("Themed");
  expect(doc.parts).toHaveLength(1);

  await openPublished(page);
});

test("an off-menu font is rejected with the named error", async () => {
  const theme: Theme = {
    ...DEFAULT_THEME,
    fonts: { ...DEFAULT_THEME.fonts, serif: "Papyrus" as Theme["fonts"]["serif"] },
  };
  const msg = await refusal("bad-font", theme);
  expect(msg).toContain("HTTP 422");
  expect(msg).toContain("fonts.serif: off-menu");
});

test("a 4.4:1 ink is rejected with the named error", async () => {
  // #7A7A7A against the default background is 4.40:1, under the 4.5 floor.
  const theme: Theme = { ...DEFAULT_THEME, colors: { ...DEFAULT_THEME.colors, ink: "#7A7A7A" } };
  const msg = await refusal("bad-ink", theme);
  expect(msg).toContain("HTTP 422");
  expect(msg).toContain("colors.ink: contrast 4.40:1 is below 4.5:1");
});

test("a missing avatar file is rejected with the named error", async () => {
  const theme: Theme = { ...DEFAULT_THEME, presence: { kind: "avatar", image: "face.webp" } };
  const msg = await refusal("bad-avatar", theme);
  expect(msg).toContain("HTTP 422");
  expect(msg).toContain('presence.image: missing avatar file "assets/face.webp"');
});

/** The player that proxies to this Worker, on the augio the valid theme just published. */
async function openPublished(page: Page): Promise<void> {
  await page.goto(`http://localhost:${WORKER_PLAYER_PORT}/${HANDLE}/ok-theme?poll=500`);
  await page.waitForFunction(() => window.__agu && window.__agu.parts().length === 1);
  await page.waitForSelector('.part[data-n="1"] canvas:not(.unplayed)');
  await expect(page).toHaveTitle("Themed");
  await page.evaluate(() => window.__agu.seek(1, 0.3));
  await page.waitForTimeout(300);
  mkdirSync(".superpowers/shots", { recursive: true });
  await page.screenshot({ path: join(".superpowers/shots", "theme-published.png") });
}

test("a published light theme paints the board and the page in the creator's colours", async ({ page }) => {
  const light: Theme = {
    colors: { bg: "#FBF8F3", ink: "#1B2A4A", muted: "#5B6475", rule: "#E3DED6", emphasis: "#C2410C", link: "#1D4ED8" },
    fonts: { serif: "Source Serif 4", mono: "JetBrains Mono" },
    presence: { kind: "initials", text: "AL" },
  };
  await publish("light-theme", light);
  await page.goto(`http://localhost:${WORKER_PLAYER_PORT}/${HANDLE}/light-theme?poll=500`);
  await page.waitForFunction(() => window.__agu && window.__agu.parts().length === 1);
  await page.waitForSelector('.part[data-n="1"] canvas:not(.unplayed)');
  await page.evaluate(() => window.__agu.seek(1, 0.3));
  await page.waitForTimeout(300);
  const corner = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.part[data-n="1"] canvas')!;
    return Array.from(c.getContext("2d")!.getImageData(4, 4, 1, 1).data.slice(0, 3));
  });
  expect(corner).toEqual([0xfb, 0xf8, 0xf3]);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(251, 248, 243)");
  expect(await page.evaluate(() => document.fonts.check('400 40px "Source Serif 4"'))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
  await page.screenshot({ path: join(".superpowers/shots", "theme-light.png") });
});
