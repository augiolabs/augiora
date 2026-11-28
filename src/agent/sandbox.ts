import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";

export type ScriptResult = { ok: true; value: unknown } | { ok: false; error: string };

const MEMORY_LIMIT = 16 * 1024 * 1024;
/** Interrupt checks allowed before a script is stopped. Wall-clock timers are frozen in workerd, so count ticks. */
export const MAX_TICKS = 10_000;

let wasmModule: WebAssembly.Module | undefined;
let cached: Promise<QuickJSWASMModule> | undefined;

/** Workers cannot compile wasm at runtime: the entry point imports the .wasm file and passes it here once. */
export function configureSandbox(module: WebAssembly.Module): void {
  wasmModule = module;
  cached = undefined;
}

function loadModule(): Promise<QuickJSWASMModule> {
  cached ??= newQuickJSWASMModuleFromVariant(wasmModule ? newVariant(baseVariant, { wasmModule }) : baseVariant);
  return cached;
}

/** Runs untrusted code in a fresh QuickJS runtime: no host objects, no network, 16 MB, tick-limited. */
export async function runScript(code: string): Promise<ScriptResult> {
  const qjs = await loadModule();
  const rt = qjs.newRuntime();
  try {
    rt.setMemoryLimit(MEMORY_LIMIT);
    let ticks = 0;
    rt.setInterruptHandler(() => ++ticks > MAX_TICKS);
    const ctx = rt.newContext();
    try {
      const r = ctx.evalCode(code);
      if (r.error) {
        const err = ctx.dump(r.error) as unknown;
        r.error.dispose();
        return { ok: false, error: errorText(err) };
      }
      const value = ctx.dump(r.value) as unknown;
      r.value.dispose();
      return { ok: true, value };
    } finally {
      ctx.dispose();
    }
  } catch (e) {
    return { ok: false, error: errorText(e) };
  } finally {
    try {
      rt.dispose();
    } catch {
      // a runtime that hit its memory limit may fail to dispose cleanly
    }
  }
}

function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const o = e as { name?: unknown; message?: unknown };
    if (typeof o.message === "string") return `${typeof o.name === "string" ? o.name + ": " : ""}${o.message}`;
  }
  return typeof e === "string" ? e : (JSON.stringify(e) ?? "unknown error");
}
