import type { PhotoSource, TimedPart } from "../src/scene/types";
import type { Env } from "./env";

/** The main thread: parts 1..N from public/feed/feed.json, served by the assets binding. */
export async function mainParts(env: Env): Promise<TimedPart[]> {
  const res = await env.ASSETS.fetch("https://assets.local/feed/feed.json");
  if (!res.ok) return [];
  const body = (await res.json()) as { parts?: TimedPart[] };
  return body.parts ?? [];
}

/** Strict variant for numbering a follow-up: a failed fetch or a feed without parts throws, so the Workflow step
 *  retries instead of numbering the follow-up onto main part 1. */
export async function mainPartsStrict(env: Env): Promise<TimedPart[]> {
  const res = await env.ASSETS.fetch("https://assets.local/feed/feed.json");
  if (!res.ok) throw new Error(`feed.json fetch answered ${res.status}`);
  const body = (await res.json()) as { parts?: TimedPart[] };
  if (!Array.isArray(body.parts)) throw new Error("feed.json has no parts array");
  return body.parts;
}

/** The agu's photo library as the main build published it in feed.json (follow-ups may place these photos). */
export async function photoLibrary(env: Env): Promise<Record<string, PhotoSource>> {
  const res = await env.ASSETS.fetch("https://assets.local/feed/feed.json");
  if (!res.ok) return {};
  const body = (await res.json()) as { photos?: Record<string, PhotoSource> };
  return body.photos ?? {};
}

export async function followupParts(db: D1Database): Promise<TimedPart[]> {
  const { results } = await db.prepare("SELECT json FROM parts WHERE augio_id = '' ORDER BY n").all<{ json: string }>();
  return results.map((r) => JSON.parse(r.json) as TimedPart);
}
