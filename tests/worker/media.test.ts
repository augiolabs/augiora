import { describe, expect, test } from "vitest";
import { serveMedia } from "../../worker/media";
import { routeRequest } from "../../worker/router";
import type { Env } from "../../worker/env";
import { makeEnv } from "./helpers";
import { augioFilesFromContent, seedAugio } from "./seed";

const get = (env: Env, path: string, headers: Record<string, string> = {}) => routeRequest(new Request(`https://x.test${path}`, { headers }), env);

async function published(over: Partial<Env> = {}) {
  const made = makeEnv(over);
  const seeded = await seedAugio(made.env, { handle: "fuszti", slug: "intro", files: await augioFilesFromContent("stand-in") });
  return { ...made, ...seeded };
}

describe("serving version media", () => {
  test("a published file answers 200 with its type from the extension and hardened headers", async () => {
    const { env } = await published();
    const res = await get(env, "/m/fuszti/intro/1/audio/part-1.wav");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(44);
  });

  test("the content type is never the client's: an object stored with a lying type is served by its extension", async () => {
    const { env, r2, creatorId } = await published();
    const key = `augios/${creatorId}/intro/1/audio/part-1.wav`;
    r2.store.get(key)!.contentType = "text/html";
    expect((await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).headers.get("content-type")).toBe("audio/wav");
  });

  test("a Range request answers 206 and an impossible one 416", async () => {
    const { env } = await published();
    const full = new Uint8Array(await (await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).arrayBuffer());
    const part = await get(env, "/m/fuszti/intro/1/audio/part-1.wav", { range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 2-5/${full.length}`);
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([...full.slice(2, 6)]);
    const bad = await get(env, "/m/fuszti/intro/1/audio/part-1.wav", { range: `bytes=${full.length + 10}-` });
    expect(bad.status).toBe(416);
  });

  test("files that are not media are never served, even though they exist in storage", async () => {
    const { env, r2, creatorId } = await published();
    const prefix = `augios/${creatorId}/intro/1/`;
    r2.store.set(`${prefix}evil.svg`, { body: new TextEncoder().encode("<svg onload=alert(1)>"), contentType: "image/svg+xml", customMetadata: {} });
    r2.store.set(`${prefix}page.html`, { body: new TextEncoder().encode("<script>1</script>"), customMetadata: {} });
    for (const p of ["curated/source.md", "speech/part-1.json", "feed.json", "augio.json", "thread.json", "evil.svg", "page.html", "audio/missing.mp3", "%2e%2e/2/audio/part-1.wav", "audio/%2e%2e/%2e%2e/x.wav"]) {
      const res = await get(env, `/m/fuszti/intro/1/${p}`);
      expect([p, res.status]).toEqual([p, 404]);
    }
  });

  test("a hidden augio, an unpublished version, a suspended creator and unknown names answer 404", async () => {
    const { env, augioId, creatorId } = await published();
    expect((await get(env, "/m/fuszti/intro/2/audio/part-1.wav")).status).toBe(404);
    expect((await get(env, "/m/nobody/intro/1/audio/part-1.wav")).status).toBe(404);
    expect((await get(env, "/m/fuszti/other/1/audio/part-1.wav")).status).toBe(404);
    await env.DB.prepare("UPDATE augios SET status = 'hidden' WHERE id = ?").bind(augioId).run();
    expect((await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).status).toBe(404);
    await env.DB.prepare("UPDATE augios SET status = 'live' WHERE id = ?").bind(augioId).run();
    expect((await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).status).toBe(200);
    await env.DB.prepare("UPDATE creators SET status = 'suspended' WHERE id = ?").bind(creatorId).run();
    expect((await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).status).toBe(404);
  });

  test("a version that is still being uploaded is not served", async () => {
    const { env, augioId, r2, creatorId } = await published();
    await env.DB.prepare("INSERT INTO augio_versions (augio_id, version) VALUES (?, 2)").bind(augioId).run();
    r2.store.set(`augios/${creatorId}/intro/2/audio/part-1.wav`, { body: new Uint8Array(60), customMetadata: {} });
    expect((await get(env, "/m/fuszti/intro/2/audio/part-1.wav")).status).toBe(404);
  });

  test("an older published version is still served while the augio is live", async () => {
    const { env, token } = await published();
    await seedAugio(env, { handle: "fuszti", slug: "intro", files: await augioFilesFromContent("stand-in"), version: 2, token });
    expect((await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).status).toBe(200);
    expect((await get(env, "/m/fuszti/intro/2/audio/part-1.wav")).status).toBe(200);
  });

  test("another creator's files are not reachable through one's own handle", async () => {
    const { env } = await published();
    await seedAugio(env, { handle: "cubix", slug: "intro", files: await augioFilesFromContent("stand-in") });
    const a = await (await get(env, "/m/fuszti/intro/1/audio/part-1.wav")).arrayBuffer();
    expect(a.byteLength).toBeGreaterThan(44);
    expect((await get(env, "/m/cubix/intro/1/audio/part-1.wav")).status).toBe(200);
    expect((await get(env, "/m/cubix/intro/2/audio/part-1.wav")).status).toBe(404);
  });

  test("serveMedia refuses a path that is not safe or not served", async () => {
    const { env } = await published();
    const req = new Request("https://x.test/m/fuszti/intro/1/x");
    expect((await serveMedia(req, env, "fuszti", "intro", 1, "../x.wav")).status).toBe(404);
    expect((await serveMedia(req, env, "fuszti", "intro", 1, "feed.json")).status).toBe(404);
    expect((await serveMedia(req, env, "fuszti", "intro", 1, "audio/part-1.wav")).status).toBe(200);
  });

  test("only GET and HEAD are answered", async () => {
    const { env } = await published();
    const res = await routeRequest(new Request("https://x.test/m/fuszti/intro/1/audio/part-1.wav", { method: "POST", body: "x" }), env);
    expect(res.status).toBe(405);
  });
});

describe("routing", () => {
  test("GET / redirects to ROOT_REDIRECT when it is set, and falls through to the assets when it is not", async () => {
    const { env } = makeEnv({ ROOT_REDIRECT: "/fuszti/claude-code-setup" });
    const res = await get(env, "/");
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect([to.origin, to.pathname]).toEqual(["https://x.test", "/fuszti/claude-code-setup"]);
    expect((await get(makeEnv().env, "/")).status).toBe(200); // the stub ASSETS binding answers
    expect((await get(env, "/fuszti/claude-code-setup")).status).toBe(200); // other paths still go to the assets
  });

  test("without ROOT_REDIRECT, a hosted deployment serves the landing page at /; fakes keep the player there", async () => {
    const asked: string[] = [];
    const assets = { fetch: async (r: Request) => (asked.push(new URL(r.url).pathname), new Response("page")) } as unknown as Fetcher;
    const hosted = makeEnv({ USE_FAKES: undefined, ASSETS: assets }).env;
    expect((await get(hosted, "/")).status).toBe(200);
    expect(asked).toEqual(["/landing"]);
    await get(makeEnv({ ASSETS: assets }).env, "/");
    expect(asked).toEqual(["/landing", "/"]);
    await get(hosted, "/fuszti/codebase-tour");
    expect(asked.at(-1)).toBe("/fuszti/codebase-tour"); // an augio link still opens the player
  });

  test("ROOT_REDIRECT must be a path on this site", async () => {
    for (const bad of ["https://evil.example/", "//evil.example", "javascript:alert(1)"]) {
      const { env } = makeEnv({ ROOT_REDIRECT: bad });
      expect([bad, (await get(env, "/")).status]).toEqual([bad, 200]);
    }
  });

  test("the single-augio routes answer 404 unless fakes or AGU_SLUG are on", async () => {
    const off = makeEnv({ USE_FAKES: undefined }).env;
    for (const p of ["/api/feed", "/api/ask/q1", "/api/audio/00000000-0000-0000-0000-000000000000.wav"]) {
      expect([p, (await get(off, p)).status]).toEqual([p, 404]);
    }
    expect((await routeRequest(new Request("https://x.test/api/ask", { method: "POST", body: "{}" }), off)).status).toBe(404);
    expect((await get(off, "/api/config")).status).toBe(200); // the player needs it in both modes
    const fakes = makeEnv().env;
    expect((await get(fakes, "/api/feed")).status).toBe(200);
    const slug = makeEnv({ USE_FAKES: undefined, AGU_SLUG: "stand-in" }).env;
    expect((await get(slug, "/api/feed")).status).toBe(200);
  });

  test("the creator API is routed", async () => {
    const { env } = makeEnv({ USE_FAKES: undefined });
    expect((await get(env, "/api/creator/augios")).status).toBe(401);
  });
});
