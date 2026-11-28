// Runs scripts/build-thread.ts through vite's module loader, so the TypeScript sources need no build step.
import { createServer } from "vite";
import { repoRoot } from "./repo-root.mjs";

const root = repoRoot(import.meta.url);
const server = await createServer({ root, appType: "custom", server: { middlewareMode: true }, logLevel: "error" });
try {
  const mod = await server.ssrLoadModule("/scripts/build-thread.ts");
  await mod.main(root);
} finally {
  await server.close();
}
