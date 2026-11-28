import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { FakeTts } from "../../src/tts/fake";
import { parseNarration } from "../../src/scene/narration";
import { contentTypeFor, type VersionFile } from "../../worker/augio";
import { SCOPES, createToken } from "../../worker/auth";
import { handleCreator, type CreatorDeps } from "../../worker/creator-api";
import type { Env } from "../../worker/env";
import { textSha256 } from "../../worker/replay-tts";

export const sha256Hex = async (b: Uint8Array): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");

const enc = (s: string) => new TextEncoder().encode(s);

export const DEFAULT_CONFIG = {
  title: "Intro",
  language: "en",
  voice: { id: "Sulafat", style: "", model: "gemini-3.8-flash-tts" },
};

/**
 * The files of an uploadable version built from tests/fixtures/<slug> (or content/<slug> for the stand-in): augio.json, thread.json, a fake-voice speech file and
 * audio per part, the clips and photos with their media, and every *.md under curated/. Media are read from disk as is.
 */
export async function augioFilesFromContent(
  slug: string,
  config: Record<string, unknown> = DEFAULT_CONFIG,
): Promise<Map<string, Uint8Array>> {
  const dir = existsSync(join("tests", "fixtures", slug)) ? join("tests", "fixtures", slug) : join("content", slug);
  const files = new Map<string, Uint8Array>();
  files.set("augio.json", enc(JSON.stringify(config)));
  const threadText = readFileSync(join(dir, "thread.json"), "utf8");
  files.set("thread.json", enc(threadText));
  const parts = JSON.parse(threadText) as { narration: string }[];
  const tts = new FakeTts();
  for (const [i, part] of parts.entries()) {
    const spoken = parseNarration(part.narration).spoken;
    const r = await tts.synthesize(spoken);
    const n = i + 1;
    files.set(`audio/part-${n}.wav`, r.audio);
    files.set(
      `speech/part-${n}.json`,
      enc(
        JSON.stringify({
          textSha256: await textSha256(spoken),
          mime: r.mime,
          durationSec: r.durationSec,
          words: r.words,
          audio: `audio/part-${n}.wav`,
        }),
      ),
    );
  }
  for (const sub of ["clips", "photos"]) {
    if (!existsSync(join(dir, sub))) continue;
    for (const f of readdirSync(join(dir, sub)))
      files.set(`${sub}/${f}`, new Uint8Array(readFileSync(join(dir, sub, f))));
  }
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")))
    files.set(`curated/${f}`, new Uint8Array(readFileSync(join(dir, f))));
  return files;
}

export async function manifestOf(files: Map<string, Uint8Array>): Promise<{ files: VersionFile[] }> {
  const out: VersionFile[] = [];
  for (const [path, bytes] of files)
    out.push({ path, size: bytes.length, sha256: await sha256Hex(bytes), contentType: contentTypeFor(path)! });
  return { files: out };
}

const BASE = "https://x.test/api/creator";

/** A PUT of one file the way the creator CLI sends it. */
export function putFileReq(
  token: string,
  slug: string,
  version: number,
  path: string,
  body: Uint8Array,
  sha?: Promise<string> | string,
): Promise<Request> {
  return Promise.resolve(sha ?? sha256Hex(body)).then(
    (hash) =>
      new Request(`${BASE}/augios/${slug}/versions/${version}/files/${path}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "x-content-sha256": hash, "content-length": String(body.length) },
        body: body as Uint8Array<ArrayBuffer>,
      }),
  );
}

export const publishReq = (token: string, slug: string, version: number, manifest: unknown): Request =>
  new Request(`${BASE}/augios/${slug}/versions/${version}/publish`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ manifest }),
  });

/** Creates the creator (when missing) with an all-scope token, then uploads and publishes a version through `handleCreator`. */
export async function seedAugio(
  env: Env,
  o: {
    handle: string;
    slug: string;
    files: Map<string, Uint8Array>;
    version?: number;
    token?: string;
    deps?: CreatorDeps;
  },
): Promise<{ creatorId: string; augioId: string; token: string }> {
  const version = o.version ?? 1;
  let creator = await env.DB.prepare("SELECT id FROM creators WHERE handle = ?").bind(o.handle).first<{ id: string }>();
  if (!creator) {
    const id = `c-${o.handle}`;
    await env.DB.prepare("INSERT INTO creators (id, handle, name) VALUES (?, ?, ?)").bind(id, o.handle, o.handle).run();
    creator = { id };
  }
  const token =
    o.token ??
    (await createToken(env.DB, { creatorId: creator.id, description: "seed", scopes: [...SCOPES], expiresAt: null }))
      .token;
  for (const [path, bytes] of o.files) {
    const res = await handleCreator(await putFileReq(token, o.slug, version, path, bytes), env, o.deps);
    if (res.status !== 204) throw new Error(`seed upload ${path} failed: ${res.status} ${await res.text()}`);
  }
  const res = await handleCreator(publishReq(token, o.slug, version, await manifestOf(o.files)), env, o.deps);
  if (res.status !== 200) throw new Error(`seed publish failed: ${res.status} ${await res.text()}`);
  const row = await env.DB.prepare("SELECT id FROM augios WHERE creator_id = ? AND slug = ?")
    .bind(creator.id, o.slug)
    .first<{ id: string }>();
  return { creatorId: creator.id, augioId: row!.id, token };
}
