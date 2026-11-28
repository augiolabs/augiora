import { contentTypeFor, isServed, safeFilePath, versionPrefix } from "./augio";
import type { Env } from "./env";
import { serveObject } from "./range";

const notFound = () => Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });

/**
 * `/m/<handle>/<slug>/<version>/<path>`: one file of a published version. The creator comes from the database, never from
 * the URL, so a path cannot reach another creator's folder. Only audio, video and image files under the served folders
 * are answered; the content type comes from the extension (never what the uploader said) and the response is sandboxed,
 * so a hostile file cannot run as part of this site. An older version stays served while the augio is live.
 */
export async function serveMedia(
  req: Request,
  env: Env,
  handle: string,
  slug: string,
  version: number,
  path: string,
): Promise<Response> {
  const type = contentTypeFor(path);
  if (safeFilePath(path) === null || !isServed(path) || type === null || !Number.isInteger(version) || version < 1)
    return notFound();
  const row = await env.DB.prepare(
    `SELECT a.creator_id FROM augios a
     JOIN creators c ON c.id = a.creator_id
     JOIN augio_versions v ON v.augio_id = a.id
     WHERE c.handle = ? AND a.slug = ? AND v.version = ? AND a.status = 'live' AND c.status = 'active' AND v.status = 'published'`,
  )
    .bind(handle, slug, version)
    .first<{ creator_id: string }>();
  if (!row) return notFound();
  return serveObject(req, env.AUDIO, versionPrefix(row.creator_id, slug, version) + path, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
  });
}
