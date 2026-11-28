import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

/** Dev stand-in for the Worker: GET /api/feed serves the file `npm run thread` wrote. */
function feedApi(): Plugin {
  return {
    name: "agu-feed-api",
    configureServer(server) {
      server.middlewares.use("/api/feed", async (req, res, next) => {
        if (req.method !== "GET") return next();
        try {
          const body = await readFile(join(server.config.publicDir, "feed/feed.json"));
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          res.end(body);
        } catch {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "no feed yet, run npm run thread" }));
        }
      });
    },
  };
}

/** With AGU_API set (e2e against `wrangler dev`), /api goes to the Worker instead of the stand-in. */
const api = process.env.AGU_API;
/** A second agu next to the first: AGU_PUBLIC is the folder holding its feed/ (`npm run thread -- --out <AGU_PUBLIC>/feed`). */
const publicDir = process.env.AGU_PUBLIC || "public";

/** Two pages: the player (index.html, also every /<handle>/<slug>) and the landing page the Worker serves at "/". */
const build = { rollupOptions: { input: { main: "index.html", landing: "landing.html" } } };

export default defineConfig(api ? { publicDir, build, server: { proxy: { "/api": api } } } : { publicDir, build, plugins: [feedApi()] });
