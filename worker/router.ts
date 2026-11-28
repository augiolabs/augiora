import { handle, type ApiDeps } from "./api";
import { handleAugio } from "./augio-api";
import { handleCreator, type CreatorDeps } from "./creator-api";
import { useFakes, type Env } from "./env";
import { handleHealth } from "./health";
import { serveMedia } from "./media";

export type RouteDeps = ApiDeps & CreatorDeps;

const MEDIA = /^\/m\/([a-z0-9-]{2,40})\/([a-z0-9-]{2,40})\/(\d{1,6})\/(.+)$/;

/** A same-site absolute path only: "//host" and "scheme:" values would make this an open redirect. */
const isLocalPath = (p: string): boolean => /^\/(?!\/)[^\s\\]*$/.test(p);

/**
 * Every request the Worker answers. Paths the Worker does not own fall through to the static assets, which serve the player
 * (the single-page-application fallback turns `/<handle>/<slug>` into the player's index.html).
 */
export async function routeRequest(req: Request, env: Env, deps: RouteDeps = {}): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path.startsWith("/api/creator/")) return handleCreator(req, env, deps);
  if (path.startsWith("/api/a/")) return handleAugio(req, env, deps);
  if (path.startsWith("/m/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
    const m = MEDIA.exec(path);
    if (!m) return Response.json({ error: "not_found" }, { status: 404 });
    let file: string;
    try {
      file = decodeURIComponent(m[4]!);
    } catch {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    return serveMedia(req, env, m[1]!, m[2]!, Number(m[3]), file);
  }
  if (path === "/api/health" && req.method === "GET") return handleHealth(req, env, deps.fetch ?? fetch);
  if (path.startsWith("/api/")) {
    // The player reads this in every mode; the single-augio routes below exist only for the local fakes and a pinned AGU_SLUG.
    if (path === "/api/config" || useFakes(env) || env.AGU_SLUG) return handle(req, env, deps);
    return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  if (path === "/" && req.method === "GET") {
    if (env.ROOT_REDIRECT && isLocalPath(env.ROOT_REDIRECT)) return Response.redirect(new URL(env.ROOT_REDIRECT, req.url).href, 302);
    // A hosted deployment shows the landing page (landing.html); local dev and fake previews keep the stand-in player at "/".
    if (!useFakes(env)) return env.ASSETS.fetch(new Request(new URL("/landing", req.url), req));
  }
  return env.ASSETS.fetch(req);
}
