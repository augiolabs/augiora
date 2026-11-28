import { configureSandbox } from "../src/agent/sandbox";
import wasm from "../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm";
import type { Env } from "./env";
import { routeRequest } from "./router";

export { AskWorkflow } from "./workflow";

// Workers cannot compile wasm at runtime, so the bundled module is handed to the sandbox once.
configureSandbox(wasm);

export default {
  fetch: (req: Request, env: Env): Promise<Response> => routeRequest(req, env),
} satisfies ExportedHandler<Env>;
