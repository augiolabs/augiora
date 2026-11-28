// `node scripts/run-ts.mjs scripts/<name>.ts [args]`: runs a TypeScript script's `main(root, args)` through vite's
// module loader, like scripts/thread.mjs, so the sources need no build step.
import { createServer } from "vite";
import { repoRoot } from "./repo-root.mjs";

const [script, ...args] = process.argv.slice(2);
if (!script) throw new Error("usage: node scripts/run-ts.mjs scripts/<name>.ts [args]");
const root = repoRoot(import.meta.url);
const server = await createServer({
  root,
  configFile: false,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "error",
});
try {
  const mod = await server.ssrLoadModule(`/${script.replace(/^\.?\//, "")}`);
  await mod.main(root, args);
} finally {
  await server.close();
}
