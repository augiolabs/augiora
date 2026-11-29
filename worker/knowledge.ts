import type { TreeFile } from "../src/agent/tree";
import { KNOWLEDGE_PATH } from "../src/knowledge/validate";
import { versionPrefix } from "./augio";
import type { Env } from "./env";

/**
 * A version's knowledge bundle as `knowledge/<path>` files for the agent's tree. It is loaded inside the tool step that
 * first needs it and never returned from a step (a Workflow persists at most 1 MiB per step); a version never changes,
 * so the isolate keeps it, oldest dropped first, within KNOWLEDGE_CACHE_BYTES.
 */
export const KNOWLEDGE_CACHE_BYTES = 32_000_000;

const cache = new Map<string, { files: TreeFile[]; bytes: number }>();
let cachedBytes = 0;

export async function loadKnowledge(env: Env, creatorId: string, slug: string, version: number): Promise<TreeFile[]> {
  const key = versionPrefix(creatorId, slug, version);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.files;
  }
  const obj = await env.AUDIO.get(key + KNOWLEDGE_PATH);
  if (!obj) return [];
  const text = await obj.text();
  // Validated at publish; read defensively anyway, since the agent's tree must only ever hold strings.
  const parsed = JSON.parse(text) as { files?: unknown };
  const files: TreeFile[] = [];
  for (const f of Array.isArray(parsed.files) ? (parsed.files as { path?: unknown; text?: unknown }[]) : []) {
    if (typeof f?.path === "string" && typeof f.text === "string")
      files.push({ path: `knowledge/${f.path}`, text: f.text });
  }
  const again = cache.get(key); // another question of this version may have loaded it meanwhile
  if (again) return again.files;
  const bytes = text.length;
  while (cachedBytes + bytes > KNOWLEDGE_CACHE_BYTES && cache.size > 0) {
    const [k, v] = cache.entries().next().value!;
    cache.delete(k);
    cachedBytes -= v.bytes;
  }
  if (bytes <= KNOWLEDGE_CACHE_BYTES) {
    cache.set(key, { files, bytes });
    cachedBytes += bytes;
  }
  return files;
}
