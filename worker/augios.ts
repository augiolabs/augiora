import type { AugioConfig } from "./publish-compile";

/** A published, visible augio at its current version. */
export type LiveAugio = {
  id: string;
  creatorId: string;
  creatorName: string;
  handle: string;
  slug: string;
  version: number;
  config: AugioConfig;
};

/** The augio behind `/<handle>/<slug>`; null when it is unknown, hidden, unpublished or its creator is suspended. */
export async function getLiveAugio(db: D1Database, handle: string, slug: string): Promise<LiveAugio | null> {
  const r = await db
    .prepare(
      `SELECT a.id, a.creator_id, c.name AS creator_name, c.handle, a.slug, a.current_version AS version, v.config
       FROM augios a
       JOIN creators c ON c.id = a.creator_id
       JOIN augio_versions v ON v.augio_id = a.id AND v.version = a.current_version
       WHERE c.handle = ? AND a.slug = ? AND a.status = 'live' AND c.status = 'active' AND v.status = 'published'`,
    )
    .bind(handle, slug)
    .first<{
      id: string;
      creator_id: string;
      creator_name: string;
      handle: string;
      slug: string;
      version: number;
      config: string;
    }>();
  if (!r) return null;
  return {
    id: r.id,
    creatorId: r.creator_id,
    creatorName: r.creator_name,
    handle: r.handle,
    slug: r.slug,
    version: r.version,
    config: JSON.parse(r.config) as AugioConfig,
  };
}
