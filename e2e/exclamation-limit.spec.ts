import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { uploadVersion } from "../scripts/publish";
import { parseNarration } from "../src/scene/narration";
import { FakeTts } from "../src/tts/fake";
import { contentTypeFor, type VersionFile } from "../worker/augio";
import { textSha256 } from "../worker/replay-tts";
import { E2E_STATE, WORKER_PLAYER_PORT, WORKER_PORT } from "../playwright.config";
import { PHONE } from "./helpers";

/**
 * Publish against the Worker this suite already boots. Two exclamation marks are refused at the house
 * limit of one, and the same narration publishes when augio.json sets style.maxExclamations. The player
 * then draws both marks as captions.
 */
const API = `http://127.0.0.1:${WORKER_PORT}`;
const HANDLE = "bang-e2e";
const NARRATION = "[a]It works! Really!";
const VOICE = { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" };
const TOKEN_ID = "a11ce0e2e0000002";
const TOKEN_SECRET = "cd".repeat(32);
const TOKEN = `augio_${TOKEN_ID}_${TOKEN_SECRET}`;
const SHOTS = join(".superpowers", "shots");

test.use({ viewport: PHONE, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 120_000 });

test.beforeAll(() => {
  const hash = createHash("sha256").update(TOKEN_SECRET).digest("hex");
  const sql = [
    `INSERT OR IGNORE INTO creators (id, handle, name) VALUES ('c0ffeec0ffee0002', '${HANDLE}', 'Bang')`,
    `INSERT OR IGNORE INTO api_tokens (id, creator_id, description, secret_hash, scopes, expires_at, created_by) VALUES ('${TOKEN_ID}', 'c0ffeec0ffee0002', 'e2e', '${hash}', '["publish","read"]', '2030-01-01T00:00:00.000Z', 'admin')`,
  ].join("; ");
  execFileSync("npx", ["wrangler", "d1", "execute", "agu", "--local", "--persist-to", E2E_STATE, "--command", sql], {
    cwd: process.cwd(),
    stdio: "pipe",
  });
});

const enc = (s: string) => new TextEncoder().encode(s);

/** One part whose narration ends two sentences with "!". `maxExclamations` is omitted when the house limit should apply. */
async function versionFiles(maxExclamations?: number): Promise<Map<string, Uint8Array>> {
  const spoken = parseNarration(NARRATION).spoken;
  const r = await new FakeTts().synthesize(spoken);
  const augio = {
    title: "Loud",
    language: "en",
    voice: VOICE,
    ...(maxExclamations === undefined ? {} : { style: { maxExclamations } }),
  };
  const files = new Map<string, Uint8Array>();
  files.set("augio.json", enc(JSON.stringify(augio)));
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

async function publish(slug: string, maxExclamations?: number): Promise<{ link: string }> {
  const files = await versionFiles(maxExclamations);
  return uploadVersion({ api: API, token: TOKEN, slug, version: 1, files, manifest: manifestOf(files) });
}

/** The Worker's own words when it refuses, or "" when the publish succeeds. */
async function refusal(slug: string, maxExclamations?: number): Promise<string> {
  try {
    await publish(slug, maxExclamations);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}

test("two exclamation marks are rejected when the augio sets no limit", async () => {
  const msg = await refusal("two-bangs");
  expect(msg).toContain("HTTP 422");
  expect(msg).toMatch(/2 exclamation marks; at most 1 per part/);
});

test("style.maxExclamations lets the part publish and the player draws both marks", async ({ page }) => {
  const published = await publish("two-bangs-ok", 2);
  expect(published.link).toBe(`/${HANDLE}/two-bangs-ok`);

  const live = await fetch(`${API}/api/a/${HANDLE}/two-bangs-ok`);
  expect(live.status).toBe(200);
  const doc = (await live.json()) as { parts: { captions: { text: string }[] }[] };
  expect(doc.parts[0]!.captions.map((c) => c.text).join(" ")).toBe("It works! Really!");

  await page.goto(`http://localhost:${WORKER_PLAYER_PORT}/${HANDLE}/two-bangs-ok?poll=500`);
  await page.waitForFunction(() => window.__agu && window.__agu.parts().length === 1);
  await page.waitForSelector('.part[data-n="1"] canvas:not(.unplayed)');
  await expect(page).toHaveTitle("Loud");
  await page.evaluate(() => document.fonts.ready);

  const marks = await page.evaluate(() => {
    const part = window.__agu.parts()[0] as unknown as { captions: { text: string; t0: number; t1: number }[] };
    return part.captions.filter((c) => c.text.includes("!")).map((c) => ({ text: c.text, t: (c.t0 + c.t1) / 2 }));
  });
  expect(marks.map((m) => m.text)).toEqual(["works!", "Really!"]);

  mkdirSync(SHOTS, { recursive: true });
  for (const m of marks) {
    await page.evaluate((t) => window.__agu.seek(1, t), m.t);
    await page.waitForTimeout(300);
    const drawn = await drawnCaption(page, m.t);
    expect(drawn).toContain(m.text);
    const name = m.text.startsWith("Really") ? "exclamation-caption-really.png" : "exclamation-caption-works.png";
    await page.locator('.part[data-n="1"] canvas').screenshot({ path: join(SHOTS, name) });
  }
});

/** Caption text the player would draw at second `t` of part 1. */
async function drawnCaption(page: Page, t: number): Promise<string> {
  const ops = (await page.evaluate((time) => window.__agu.ops(0, time), t)) as { type: string; text?: string }[];
  return ops
    .filter((o) => o.type === "text" && typeof o.text === "string")
    .map((o) => o.text)
    .join(" ");
}
