/** The player's two modes: `/<handle>/<slug>` opens one augio, every other path stays the legacy single-augio page. */

export type AugioRoute = { mode: "augio"; handle: string; slug: string; base: string };
export type Route = AugioRoute | { mode: "legacy" };

const SEGMENT = /^[a-z0-9-]{2,40}$/;

/** One handle or slug: lowercase letters, digits and hyphens, with no hyphen at either end. */
function isSegment(s: string): boolean {
  return SEGMENT.test(s) && !s.startsWith("-") && !s.endsWith("-");
}

/** Exactly two well-formed segments (a trailing slash is fine) open the augio at /api/a/<handle>/<slug>; anything else is legacy. */
export function parseRoute(pathname: string): Route {
  const segs = pathname.replace(/\/+$/, "").split("/").slice(1);
  if (segs.length !== 2) return { mode: "legacy" };
  const handle = segs[0]!;
  const slug = segs[1]!;
  if (!isSegment(handle) || !isSegment(slug)) return { mode: "legacy" };
  return { mode: "augio", handle, slug, base: `/api/a/${handle}/${slug}` };
}
