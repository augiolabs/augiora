import { defineConfig } from "@playwright/test";

// Overridable so the suite can run beside a dev server on the default ports.
const PORT = Number(process.env.AGU_E2E_PORT) || 5179;
/** e2e/followup.spec.ts: a second Vite player that proxies /api to a local `wrangler dev` with fakes. */
export const WORKER_PLAYER_PORT = Number(process.env.AGU_E2E_WORKER_PLAYER_PORT) || 5180;
/** The local Worker the suite boots. e2e/theme-publish.spec.ts publishes to it. */
export const WORKER_PORT = Number(process.env.AGU_E2E_WORKER_PORT) || 8789;
/** D1 and R2 for that Worker. Wiped at the start of every run. */
export const E2E_STATE = ".wrangler/e2e";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    launchOptions: {
      args: [
        "--autoplay-policy=no-user-gesture-required",
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
  },
  webServer: [
    {
      command: `npm run thread && npx vite --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}/api/feed`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Fresh local state each run; fakes only (worker/local.env), never .dev.vars or real keys.
      command:
        `rm -rf ${E2E_STATE} && npx wrangler d1 migrations apply agu --local --persist-to ${E2E_STATE} && ` +
        `npx wrangler dev --local --port ${WORKER_PORT} --persist-to ${E2E_STATE} --env-file worker/local.env --var VISITOR_DAILY_LIMIT:20 --var GLOBAL_DAILY_LIMIT:50`,
      url: `http://localhost:${WORKER_PORT}/api/feed`,
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: `AGU_API=http://localhost:${WORKER_PORT} npx vite --port ${WORKER_PLAYER_PORT} --strictPort`,
      url: `http://localhost:${WORKER_PLAYER_PORT}/api/feed`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
