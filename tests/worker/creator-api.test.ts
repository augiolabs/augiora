import { describe, expect, test } from "vitest";
import { createToken } from "../../worker/auth";
import { handleCreator } from "../../worker/creator-api";
import { LIMITS } from "../../worker/augio";
import type { Env } from "../../worker/env";
import { KNOWLEDGE_FILE_BYTES } from "../../src/knowledge/validate";
import { routeRequest } from "../../worker/router";
import { makeEnv } from "./helpers";
import { augioFilesFromContent, manifestOf, publishReq, putFileReq, seedAugio, sha256Hex } from "./seed";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const deps = (fetchFn?: typeof fetch) => ({ now: () => NOW, ...(fetchFn ? { fetch: fetchFn } : {}) });
const enc = (s: string) => new TextEncoder().encode(s);

/** Answers like Commons for every title in a (batched) request; records the titles and how many calls were made. */
function commonsStub(license: string | ((title: string) => string) = "CC BY-SA 4.0") {
  const titles: string[] = [];
  let calls = 0;
  const fn = (async (url: string) => {
    calls++;
    const asked = (new URL(url).searchParams.get("titles") ?? "").split("|");
    titles.push(...asked);
    const pages = asked.map((title) => ({
      title,
      imageinfo: [
        {
          extmetadata: {
            LicenseShortName: { value: typeof license === "string" ? license : license(title) },
            NonFree: { value: "false" },
          },
        },
      ],
    }));
    return Response.json({ query: { pages } });
  }) as unknown as typeof fetch;
  return { fn, titles, calls: () => calls };
}

/** What the photos' own JSON says their licence is, by Commons title: a faithful Commons for the real valencia content. */
const licensesOf = (files: Map<string, Uint8Array>) =>
  new Map(
    [...files]
      .filter(([p]) => /^photos\/[^/]+\.json$/.test(p))
      .map(([, b]) => JSON.parse(new TextDecoder().decode(b)) as { title: string; credit: { license: string } })
      .map((m) => [m.title, m.credit.license] as const),
  );

const listReq = (token: string) =>
  new Request("https://x.test/api/creator/augios", { headers: { authorization: `Bearer ${token}` } });
const hideReq = (token: string, slug: string) =>
  new Request(`https://x.test/api/creator/augios/${slug}/hide`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
const call = (env: Env, req: Request, fetchFn?: typeof fetch) => handleCreator(req, env, deps(fetchFn));

async function newCreator(
  env: Env,
  id: string,
  handle: string,
  scopes: ("read" | "publish" | "voice" | "tokens")[] = ["read", "publish"],
) {
  await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES (?, ?, ?)").bind(id, handle, handle).run();
  return (
    await createToken(env.DB, {
      creatorId: id,
      description: "t",
      scopes,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    })
  ).token;
}

const standIn = () => augioFilesFromContent("stand-in");

describe("upload and publish", () => {
  test("a stand-in version publishes: listed live at version 1, stored under the creator's prefix, with a feed.json", async () => {
    const { env, r2 } = makeEnv();
    const { creatorId, token } = await seedAugio(env, {
      handle: "fuszti",
      slug: "intro",
      files: await standIn(),
      deps: deps(),
    });
    const res = await call(env, listReq(token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ slug: "intro", status: "live", version: 1 }]);
    const keys = [...r2.store.keys()];
    expect(keys.length).toBeGreaterThan(3);
    expect(keys.every((k) => k.startsWith(`augios/${creatorId}/intro/1/`))).toBe(true);
    const feed = JSON.parse(new TextDecoder().decode(r2.store.get(`augios/${creatorId}/intro/1/feed.json`)!.body)) as {
      version: number;
      parts: { audioUrl: string }[];
    };
    expect(feed.version).toBe(1);
    expect(feed.parts[0]!.audioUrl).toBe("/m/fuszti/intro/1/audio/part-1.wav");
    const v = env.DB as unknown as { raw: import("node:sqlite").DatabaseSync };
    const row = v.raw.prepare("SELECT status, config FROM augio_versions").get() as { status: string; config: string };
    expect(row.status).toBe("published");
    expect(JSON.parse(row.config)).toMatchObject({ title: "Intro", language: "en" });
  });

  test("the publish response carries the link", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    for (const [p, b] of files) expect((await call(env, await putFileReq(token, "intro", 1, p, b))).status).toBe(204);
    const res = await call(env, publishReq(token, "intro", 1, await manifestOf(files)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ link: "/fuszti/intro", version: 1 });
  });

  test("hostile file paths are refused and nothing is stored", async () => {
    const { env, r2 } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const body = enc("x");
    // Encoded forms survive URL parsing and reach the handler: they must answer 400.
    for (const raw of [
      "a%2F..%2Fx.json",
      "%2Fx.json",
      "a%5Cb.json",
      "A.json",
      "x.svg",
      "x.html",
      "a%2F%2Fb.json",
      "x.json%00",
      "feed.json",
      ".hidden.json",
    ]) {
      const res = await call(env, await putFileReq(token, "intro", 1, raw, body));
      expect([raw, res.status]).toEqual([raw, 400]);
    }
    // Forms the URL parser normalises away never match a route; still nothing may be stored.
    for (const raw of ["../x.json", "%2e%2e/x.json"]) {
      const res = await call(env, await putFileReq(token, "intro", 1, raw, body));
      expect([400, 404]).toContain(res.status);
    }
    expect(r2.store.size).toBe(0);
  });

  test("a wrong x-content-sha256 is refused at upload and stores nothing", async () => {
    const { env, r2 } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const res = await call(env, await putFileReq(token, "intro", 1, "augio.json", enc("{}"), "0".repeat(64)));
    expect(res.status).toBe(400);
    expect(r2.store.size).toBe(0);
    const missing = new Request("https://x.test/api/creator/augios/intro/versions/1/files/augio.json", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-length": "2" },
      body: enc("{}"),
    });
    expect((await call(env, missing)).status).toBe(400);
    const badFormat = await putFileReq(token, "intro", 1, "augio.json", enc("{}"), "XYZ");
    expect((await call(env, badFormat)).status).toBe(400);
  });

  test("a manifest hash that differs from what was uploaded fails the publish and names the file", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    for (const [p, b] of files) await call(env, await putFileReq(token, "intro", 1, p, b));
    const manifest = await manifestOf(files);
    manifest.files.find((f) => f.path === "thread.json")!.sha256 = "1".repeat(64);
    const res = await call(env, publishReq(token, "intro", 1, manifest));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("thread.json");
  });

  test("a PUT without Content-Length or over a cap answers 413", async () => {
    const { env, r2 } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const noLength = new Request("https://x.test/api/creator/augios/intro/versions/1/files/augio.json", {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "x-content-sha256": await sha256Hex(enc("{}")) },
      body: enc("{}"),
    });
    expect((await call(env, noLength)).status).toBe(413);
    const over = new Request("https://x.test/api/creator/augios/intro/versions/1/files/audio/part-1.mp3", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "x-content-sha256": "a".repeat(64),
        "content-length": String(LIMITS.fileBytes + 1),
      },
      body: enc("x"),
    });
    expect((await call(env, over)).status).toBe(413);
    const bigText = new Request("https://x.test/api/creator/augios/intro/versions/1/files/thread.json", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "x-content-sha256": "a".repeat(64),
        "content-length": String(3 * 1024 * 1024),
      },
      body: enc("x"),
    });
    expect((await call(env, bigText)).status).toBe(413);
    expect(r2.store.size).toBe(0);
  });

  test("an open version refuses files past the per-version caps", async () => {
    const { env, r2 } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const prefix = "augios/c1/intro/1/";
    // 399 existing objects: the 400th file is fine, the 401st is not.
    for (let i = 0; i < 399; i++)
      r2.store.set(`${prefix}audio/p${i}.mp3`, { body: new Uint8Array(1), customMetadata: {} });
    expect((await call(env, await putFileReq(token, "intro", 1, "augio.json", enc("{}")))).status).toBe(204);
    expect((await call(env, await putFileReq(token, "intro", 1, "thread.json", enc("[]")))).status).toBe(413);
  });

  test("uploading into a published version or skipping a version number answers 409", async () => {
    const { env } = makeEnv();
    const { token } = await seedAugio(env, { handle: "fuszti", slug: "intro", files: await standIn(), deps: deps() });
    expect((await call(env, await putFileReq(token, "intro", 1, "augio.json", enc("{}")))).status).toBe(409);
    expect((await call(env, await putFileReq(token, "intro", 3, "augio.json", enc("{}")))).status).toBe(409);
    expect((await call(env, await putFileReq(token, "intro", 2, "augio.json", enc("{}")))).status).toBe(204);
    // version 3 is not allowed while version 2 is still open
    expect((await call(env, await putFileReq(token, "intro", 3, "augio.json", enc("{}")))).status).toBe(409);
    expect((await call(env, await putFileReq(token, "brand-new", 2, "augio.json", enc("{}")))).status).toBe(409);
    expect((await call(env, await putFileReq(token, "intro", 0, "augio.json", enc("{}")))).status).toBe(400);
  });

  test("a publish that fails to compile answers 422 and leaves the live version alone", async () => {
    const { env, r2 } = makeEnv();
    const { token, creatorId } = await seedAugio(env, {
      handle: "fuszti",
      slug: "intro",
      files: await standIn(),
      deps: deps(),
    });
    const broken = await standIn();
    broken.set("thread.json", enc("not json"));
    for (const [p, b] of broken) expect((await call(env, await putFileReq(token, "intro", 2, p, b))).status).toBe(204);
    const res = await call(env, publishReq(token, "intro", 2, await manifestOf(broken)));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { errors: string[] }).errors.length).toBeGreaterThan(0);
    expect(await (await call(env, listReq(token))).json()).toEqual([{ slug: "intro", status: "live", version: 1 }]);
    expect(r2.store.has(`augios/${creatorId}/intro/2/feed.json`)).toBe(false);
    // the creator fixes the file in the same open version and publishes it
    const fixed = await standIn();
    expect(
      (await call(env, await putFileReq(token, "intro", 2, "thread.json", fixed.get("thread.json")!))).status,
    ).toBe(204);
    expect((await call(env, publishReq(token, "intro", 2, await manifestOf(fixed)))).status).toBe(200);
    expect(await (await call(env, listReq(token))).json()).toEqual([{ slug: "intro", status: "live", version: 2 }]);
  });

  test("a publish with a missing file or size mismatch answers 422 naming the file; a second publish of the same version answers 409", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    const skipped = "speech/part-1.json";
    for (const [p, b] of files) if (p !== skipped) await call(env, await putFileReq(token, "intro", 1, p, b));
    const res = await call(env, publishReq(token, "intro", 1, await manifestOf(files)));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain(skipped);
    await call(env, await putFileReq(token, "intro", 1, skipped, files.get(skipped)!));
    expect((await call(env, publishReq(token, "intro", 1, await manifestOf(files)))).status).toBe(200);
    expect((await call(env, publishReq(token, "intro", 1, await manifestOf(files)))).status).toBe(409);
  });

  test("files that were uploaded but are not in the manifest are deleted at publish", async () => {
    const { env, r2 } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    for (const [p, b] of files) await call(env, await putFileReq(token, "intro", 1, p, b));
    await call(env, await putFileReq(token, "intro", 1, "audio/stray.mp3", enc("stray")));
    expect((await call(env, publishReq(token, "intro", 1, await manifestOf(files)))).status).toBe(200);
    expect([...r2.store.keys()].some((k) => k.endsWith("stray.mp3"))).toBe(false);
  });

  test("notes that together pass 200 KB are refused at publish, naming curated", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    files.set("curated/big-1.md", new Uint8Array(150_000).fill(97));
    files.set("curated/big-2.md", new Uint8Array(60_000).fill(97));
    for (const [p, b] of files) await call(env, await putFileReq(token, "intro", 1, p, b));
    const res = await call(env, publishReq(token, "intro", 1, await manifestOf(files)));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("curated");
    files.delete("curated/big-2.md");
    await call(env, await putFileReq(token, "intro", 1, "curated/big-1.md", files.get("curated/big-1.md")!));
    expect((await call(env, publishReq(token, "intro", 1, await manifestOf(files)))).status).toBe(200);
  });

  test("a manifest naming feed.json is refused", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    for (const [p, b] of files) await call(env, await putFileReq(token, "intro", 1, p, b));
    const manifest = await manifestOf(files);
    manifest.files.push({ path: "feed.json", size: 2, sha256: "a".repeat(64), contentType: "application/json" });
    expect((await call(env, publishReq(token, "intro", 1, manifest))).status).toBe(400);
  });

  test("a bad manifest or body answers 400", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    await call(env, await putFileReq(token, "intro", 1, "augio.json", enc("{}")));
    for (const body of [
      "not json",
      "{}",
      JSON.stringify({ manifest: { files: "x" } }),
      JSON.stringify({ manifest: { files: [] } }),
    ]) {
      const req = new Request("https://x.test/api/creator/augios/intro/versions/1/publish", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body,
      });
      expect([body, (await call(env, req)).status]).toEqual([body, 400]);
    }
  });

  test("publishing after hiding makes the augio live again", async () => {
    const { env } = makeEnv();
    const { token } = await seedAugio(env, { handle: "fuszti", slug: "intro", files: await standIn(), deps: deps() });
    expect((await call(env, hideReq(token, "intro"))).status).toBe(200);
    expect(await (await call(env, listReq(token))).json()).toEqual([{ slug: "intro", status: "hidden", version: 1 }]);
    await seedAugio(env, { handle: "fuszti", slug: "intro", files: await standIn(), version: 2, token, deps: deps() });
    expect(await (await call(env, listReq(token))).json()).toEqual([{ slug: "intro", status: "live", version: 2 }]);
  });
});

describe("who may do what", () => {
  test("no token, a bad token and an expired token answer 401 on every route", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const late = { now: () => new Date(NOW.getTime() + 2 * 86_400_000) };
    const urls: [string, string][] = [
      ["GET", "https://x.test/api/creator/augios"],
      ["PUT", "https://x.test/api/creator/augios/intro/versions/1/files/augio.json"],
      ["POST", "https://x.test/api/creator/augios/intro/versions/1/publish"],
      ["POST", "https://x.test/api/creator/augios/intro/hide"],
    ];
    for (const [method, url] of urls) {
      expect((await handleCreator(new Request(url, { method }), env, deps())).status).toBe(401);
      expect(
        (await handleCreator(new Request(url, { method, headers: { authorization: "Bearer augio_x" } }), env, deps()))
          .status,
      ).toBe(401);
      expect(
        (await handleCreator(new Request(url, { method, headers: { authorization: `Bearer ${token}` } }), env, late))
          .status,
      ).toBe(401);
    }
  });

  test("a read-only token cannot upload, publish or hide, but can list", async () => {
    const { env } = makeEnv();
    const ro = await newCreator(env, "c1", "fuszti", ["read"]);
    expect((await call(env, await putFileReq(ro, "intro", 1, "augio.json", enc("{}")))).status).toBe(403);
    expect((await call(env, publishReq(ro, "intro", 1, { files: [] }))).status).toBe(403);
    expect((await call(env, hideReq(ro, "intro"))).status).toBe(403);
    expect((await call(env, listReq(ro))).status).toBe(200);
  });

  test("a second creator sees and changes nothing of the first's augio, even with the same slug", async () => {
    const { env } = makeEnv();
    const first = await seedAugio(env, { handle: "fuszti", slug: "intro", files: await standIn(), deps: deps() });
    const other = await newCreator(env, "c2", "cubix");
    expect(await (await call(env, listReq(other))).json()).toEqual([]);
    expect((await call(env, hideReq(other, "intro"))).status).toBe(404);
    expect(await (await call(env, listReq(first.token))).json()).toEqual([
      { slug: "intro", status: "live", version: 1 },
    ]);
    // the other creator's own "intro" is a separate augio and starts at version 1
    expect((await call(env, await putFileReq(other, "intro", 1, "augio.json", enc("{}")))).status).toBe(204);
    expect((await call(env, publishReq(other, "nope", 1, { files: [] }))).status).toBe(400);
    const missing = publishReq(
      other,
      "nobody-home",
      1,
      await manifestOf(
        new Map([
          ["augio.json", enc("{}")],
          ["thread.json", enc("[]")],
        ]),
      ),
    );
    expect((await call(env, missing)).status).toBe(404);
  });

  test("unknown slug on hide is 404, an invalid slug is 400, an unknown route is 404", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    expect((await call(env, hideReq(token, "nothing-here"))).status).toBe(404);
    expect((await call(env, hideReq(token, "A_B"))).status).toBe(400);
    expect(
      (
        await call(
          env,
          new Request("https://x.test/api/creator/nope", { headers: { authorization: `Bearer ${token}` } }),
        )
      ).status,
    ).toBe(404);
  });
});

describe("photo licences", () => {
  test("every photos/*.json is re-checked against Commons and a free licence passes", async () => {
    const { env } = makeEnv();
    const files = await augioFilesFromContent("valencia-sightseeing", {
      title: "Valencia",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    });
    const stub = commonsStub((t) => licensesOf(files).get(t)!);
    await seedAugio(env, { handle: "fuszti", slug: "valencia", files, deps: deps(stub.fn) });
    expect(stub.calls()).toBe(1); // every photo in one request
    const photoJsons = [...files.keys()].filter((p) => /^photos\/[^/]+\.json$/.test(p));
    expect(photoJsons.length).toBeGreaterThan(0);
    expect(stub.titles.sort()).toEqual(
      photoJsons.map((p) => (JSON.parse(new TextDecoder().decode(files.get(p)!)) as { title: string }).title).sort(),
    );
  });

  test("a licence Commons refuses fails the publish with 422 naming the photo", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await augioFilesFromContent("valencia-sightseeing", {
      title: "Valencia",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    });
    for (const [p, b] of files) await call(env, await putFileReq(token, "valencia", 1, p, b), commonsStub().fn);
    const res = await call(
      env,
      publishReq(token, "valencia", 1, await manifestOf(files)),
      commonsStub("CC BY-NC 4.0").fn,
    );
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toMatch(/photos\/[a-z-]+\.json.*CC BY-NC 4\.0/);
    expect(await (await call(env, listReq(token))).json()).toEqual([
      { slug: "valencia", status: "live", version: null },
    ]);
  });
});

describe("larger versions and Commons checks", () => {
  const valencia = () =>
    augioFilesFromContent("valencia-sightseeing", {
      title: "Valencia",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    });

  test("a licence shown differently from what Commons says is refused, naming both", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await valencia();
    for (const [p, b] of files) await call(env, await putFileReq(token, "valencia", 1, p, b));
    // Commons says CC BY-SA 4.0 for every file, the photos' JSON says what the real data says (CC BY 2.5, CC0, ...)
    const res = await call(
      env,
      publishReq(token, "valencia", 1, await manifestOf(files)),
      commonsStub("CC BY-SA 4.0").fn,
    );
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toMatch(/photos\/[a-z-]+\.json.*(shows|differs).*CC BY-SA 4\.0/);
  });

  test("an augio with 60 more photos publishes with two Commons calls, not one per photo", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await valencia();
    const template = JSON.parse(new TextDecoder().decode(files.get("photos/arts-sciences.json")!)) as Record<
      string,
      unknown
    >;
    for (let i = 0; i < 60; i++) {
      files.set(
        `photos/clone-${i}.json`,
        new TextEncoder().encode(JSON.stringify({ ...template, name: `clone-${i}`, title: `File:Clone ${i}.jpg` })),
      );
    }
    for (const [p, b] of files) await call(env, await putFileReq(token, "valencia", 1, p, b));
    const licenses = licensesOf(files);
    const stub = commonsStub((t) => licenses.get(t)!);
    const res = await call(env, publishReq(token, "valencia", 1, await manifestOf(files)), stub.fn);
    expect([res.status, stub.calls()]).toEqual([200, 2]);
  });

  test("publish and upload still work when R2 lists in small pages", async () => {
    const { env, r2 } = makeEnv();
    r2.listPageCap = 3;
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    expect(files.size).toBeGreaterThan(8);
    for (const [p, b] of files)
      expect([p, (await call(env, await putFileReq(token, "intro", 1, p, b))).status]).toEqual([p, 204]);
    expect((await call(env, publishReq(token, "intro", 1, await manifestOf(files)))).status).toBe(200);
  });
});

describe("knowledge bundle", () => {
  const bundleBytes = (files: { path: string; text: string }[]) => enc(JSON.stringify({ format: 1, files }));

  test("publishes past the 2 MB text cap and is never served to browsers", async () => {
    const { env, r2 } = makeEnv();
    const files = await standIn();
    const big = "const line = 1;\n".repeat(200_000); // about 3.2 MB of code
    files.set(
      "knowledge.json",
      bundleBytes([
        { path: "src/big.ts", text: big.slice(0, 900_000) },
        { path: "README.md", text: big.slice(0, 900_000) },
        { path: "a/b.ts", text: big.slice(0, 900_000) },
        { path: "c.ts", text: big.slice(0, 900_000) },
      ]),
    );
    expect(files.get("knowledge.json")!.length).toBeGreaterThan(2 * 1024 * 1024);
    const { creatorId } = await seedAugio(env, { handle: "fuszti", slug: "intro", files, deps: deps() });
    expect(r2.store.has(`augios/${creatorId}/intro/1/knowledge.json`)).toBe(true);
    const res = await routeRequest(new Request("https://x.test/m/fuszti/intro/1/knowledge.json"), env);
    expect(res.status).toBe(404);
  });

  test("a bundle holding a token is refused at publish, naming the file and line", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const files = await standIn();
    files.set("knowledge.json", bundleBytes([{ path: "x.ts", text: `ok\nkey = AKIA${"IOSFODNN7EXAMPLE"}` }]));
    for (const [p, b] of files) expect((await call(env, await putFileReq(token, "intro", 1, p, b))).status).toBe(204);
    const res = await call(env, publishReq(token, "intro", 1, await manifestOf(files)));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "invalid",
      errors: ["knowledge.json: x.ts:2: looks like an AWS access key; remove it before uploading"],
    });
  });

  test("a bundle that is not JSON, or names an .env file, is refused at publish", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    for (const [bytes, error] of [
      [enc("{nope"), "knowledge.json: is not valid JSON"],
      [
        bundleBytes([{ path: "app/.env", text: "A=1" }]),
        "knowledge.json: app/.env: looks like an environment file, which usually holds secrets; leave it out",
      ],
    ] as const) {
      const files = await standIn();
      files.set("knowledge.json", bytes);
      for (const [p, b] of files) await call(env, await putFileReq(token, "intro", 1, p, b));
      const res = await call(env, publishReq(token, "intro", 1, await manifestOf(files)));
      expect(res.status).toBe(422);
      expect(((await res.json()) as { errors: string[] }).errors).toEqual([error]);
    }
  });

  test("a bundle over its own cap is refused at upload", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const res = await call(
      env,
      await putFileReq(token, "intro", 1, "knowledge.json", new Uint8Array(KNOWLEDGE_FILE_BYTES + 1)),
    );
    expect(res.status).toBe(413);
  });
});

describe("check and state, for the creator's skills", () => {
  const BASE = "https://x.test/api/creator";
  const checkReq = (token: string | null, path: string, body: string | Uint8Array) =>
    new Request(`${BASE}/check?path=${encodeURIComponent(path)}`, {
      method: "POST",
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    });
  const stateReq = (token: string, slug: string) =>
    new Request(`${BASE}/augios/${slug}/state`, { headers: { authorization: `Bearer ${token}` } });

  test("check runs publish's own validator on one file and answers in publish's words", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    const good = JSON.stringify({ format: 1, files: [{ path: "src/a.ts", text: "export {};" }] });
    expect(await (await call(env, checkReq(token, "knowledge.json", good))).json()).toEqual({
      ok: true,
      files: 1,
      bytes: 10,
    });
    const bad = JSON.stringify({ format: 1, files: [{ path: "x.ts", text: `AKIA${"IOSFODNN7EXAMPLE"}` }] });
    expect(await (await call(env, checkReq(token, "knowledge.json", bad))).json()).toEqual({
      ok: false,
      errors: ["knowledge.json: x.ts:1: looks like an AWS access key; remove it before uploading"],
    });
    const augio = JSON.stringify({
      title: "Intro",
      language: "en",
      voice: { id: "Sulafat", style: "Calm.", model: "gemini-3.8-flash-tts" },
      theme: {
        colors: {
          bg: "#101112",
          ink: "#ECEAE3",
          muted: "#8F8E88",
          rule: "#2B2C2D",
          emphasis: "#E8CB6A",
          link: "#8EBBE3",
        },
        fonts: { serif: "Papyrus", mono: "IBM Plex Mono" },
        presence: { kind: "avatar", image: "face.webp" },
      },
    });
    const r = (await (await call(env, checkReq(token, "augio.json", augio))).json()) as {
      ok: boolean;
      errors: string[];
    };
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([expect.stringMatching(/^augio\.json: fonts\.serif: off-menu "Papyrus"/)]);
    expect(await (await call(env, checkReq(token, "knowledge.json", "{nope"))).json()).toEqual({
      ok: false,
      errors: ["knowledge.json: is not valid JSON"],
    });
  });

  test("check needs a token, a supported path and a body under the file's cap", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    expect((await call(env, checkReq(null, "knowledge.json", "{}"))).status).toBe(401);
    const unsupported = await call(env, checkReq(token, "thread.json", "[]"));
    expect(unsupported.status).toBe(400);
    expect(((await unsupported.json()) as { error: string }).error).toBe("unsupported_path");
    expect((await call(env, checkReq(token, "augio.json", "x".repeat(2 * 1024 * 1024 + 1)))).status).toBe(413);
  });

  test("state reports the live version's contents to its own creator only", async () => {
    const { env } = makeEnv();
    const files = await standIn();
    files.set(
      "knowledge.json",
      enc(
        JSON.stringify({
          format: 1,
          files: [
            { path: "a.ts", text: "a" },
            { path: "b.md", text: "bb" },
          ],
        }),
      ),
    );
    const { token } = await seedAugio(env, { handle: "fuszti", slug: "intro", files, deps: deps() });
    const res = await call(env, stateReq(token, "intro"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      slug: "intro",
      status: "live",
      uploading: null,
      live: {
        version: 1,
        publishedAt: NOW.toISOString(),
        parts: 3,
        notes: { files: ["source.md"], bytes: files.get("curated/source.md")!.length },
        knowledge: { files: 2, bytes: files.get("knowledge.json")!.length },
        clips: [],
        photos: [],
      },
    });
    const other = await newCreator(env, "c2", "someone");
    expect((await call(env, stateReq(other, "intro"))).status).toBe(404);
  });

  test("check reads a recording's JSON the way publish does, and state says which recordings follow-ups may show", async () => {
    const { env } = makeEnv();
    const files = await augioFilesFromContent("valencia-sightseeing", {
      title: "Valencia",
      language: "en",
      voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
    });
    const path = "clips/serranos-gate.json";
    const meta = JSON.parse(new TextDecoder().decode(files.get(path)!)) as Record<string, unknown>;
    const opened = { ...meta, followups: "silent", timeline: [{ from: 1, to: 4, what: "the towers" }] };
    files.set(path, enc(JSON.stringify(opened)));
    const { token } = await seedAugio(env, {
      handle: "fuszti",
      slug: "valencia",
      files,
      deps: deps(commonsStub((t) => licensesOf(files).get(t)!).fn),
    });
    expect(await (await call(env, checkReq(token, path, JSON.stringify(opened)))).json()).toEqual({ ok: true });
    expect(
      await (await call(env, checkReq(token, path, JSON.stringify({ ...opened, followups: "loud" })))).json(),
    ).toEqual({
      ok: false,
      errors: [expect.stringMatching(/^clips\/serranos-gate\.json: followups must be "silent"/)],
    });
    const live = ((await (await call(env, stateReq(token, "valencia"))).json()) as { live: { clips: unknown[] } }).live;
    expect(live.clips).toEqual([
      { name: "cathedral-chalice", followups: null, moments: 0 },
      { name: "mercado-hours", followups: null, moments: 0 },
      { name: "serranos-gate", followups: "silent", moments: 1 },
    ]);
  });

  test("state shows a version that is still uploading", async () => {
    const { env } = makeEnv();
    const token = await newCreator(env, "c1", "fuszti");
    expect((await call(env, await putFileReq(token, "draft", 1, "augio.json", enc("{}")))).status).toBe(204);
    expect(await (await call(env, stateReq(token, "draft"))).json()).toEqual({
      slug: "draft",
      status: "unpublished",
      uploading: 1,
      live: null,
    });
  });
});
