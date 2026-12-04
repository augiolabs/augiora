import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";

export type ScriptResult = { ok: true; value: unknown } | { ok: false; error: string };

/** What a script or a search may read: the follow-up's file tree (`FileTree` satisfies it). Never written to. */
export type FileAccess = { matching(glob?: string): string[]; text(path: string): string | null };

const MEMORY_LIMIT = 32 * 1024 * 1024;
/** Interrupt checks allowed before a script is stopped. Wall-clock timers are frozen in workerd, so count ticks. */
export const MAX_TICKS = 10_000;
/** Matches per `grep` call; each line is cut to MAX_GREP_LINE characters. */
export const MAX_GREP_MATCHES = 50;
export const MAX_GREP_LINE = 200;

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

/** Sets host functions as globals of `ctx`; their handles are owned here and disposed right after. */
function defineGlobals(ctx: QuickJSContext, fns: Record<string, Parameters<QuickJSContext["newFunction"]>[1]>): void {
  for (const [name, fn] of Object.entries(fns)) {
    const h = ctx.newFunction(name, fn);
    ctx.setProp(ctx.global, name, h);
    h.dispose();
  }
}

/**
 * Runs `body(ctx)` in a fresh QuickJS runtime: no host objects but the ones `body` adds, no network, MEMORY_LIMIT,
 * MAX_TICKS. `interrupted` tells a stop by the tick budget apart from an error thrown by the code.
 */
async function inSandbox<T>(body: (ctx: QuickJSContext, interrupted: () => boolean) => T): Promise<T> {
  const qjs = await loadModule();
  const rt = qjs.newRuntime();
  try {
    rt.setMemoryLimit(MEMORY_LIMIT);
    let ticks = 0;
    rt.setInterruptHandler(() => ++ticks > MAX_TICKS);
    const ctx = rt.newContext();
    try {
      return body(ctx, () => ticks > MAX_TICKS);
    } finally {
      ctx.dispose();
    }
  } finally {
    try {
      rt.dispose();
    } catch {
      // a runtime that hit its memory limit may fail to dispose cleanly
    }
  }
}

/** The read-only `files` object a script sees: `files.list(glob)` and `files.read(path)`. */
const FILES_PRELUDE = `(() => {
  const list = globalThis.__files_list, read = globalThis.__files_read;
  delete globalThis.__files_list; delete globalThis.__files_read;
  globalThis.files = Object.freeze({
    list: (glob) => JSON.parse(list(glob === undefined ? "" : String(glob))),
    read: (path) => read(String(path)),
  });
})();`;

/** Runs untrusted code: the last expression is the result. With `files`, the script can list and read the tree. */
export async function runScript(code: string, files?: FileAccess): Promise<ScriptResult> {
  try {
    return await inSandbox((ctx) => {
      if (files) {
        defineGlobals(ctx, {
          __files_list: (g) => ctx.newString(JSON.stringify(files.matching(ctx.getString(g)))),
          __files_read: (p) => {
            const t = files.text(ctx.getString(p));
            return t === null ? ctx.null : ctx.newString(t);
          },
        });
        const prelude = ctx.evalCode(FILES_PRELUDE);
        if (prelude.error) {
          prelude.error.dispose();
          return { ok: false, error: "the sandbox could not set up file access" };
        }
        prelude.value.dispose();
      }
      const r = ctx.evalCode(code);
      if (r.error) {
        const err = ctx.dump(r.error) as unknown;
        r.error.dispose();
        return { ok: false, error: errorText(err) };
      }
      const value = ctx.dump(r.value) as unknown;
      r.value.dispose();
      return { ok: true, value };
    });
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export type GrepMatch = { path: string; line: number; text: string };
export type GrepResult =
  | { matches: GrepMatch[]; files_searched: number; truncated?: true; stopped?: string }
  | { error: string };

const GREP_CODE = `const re = new RegExp(__pattern, __flags);
for (const p of JSON.parse(__paths())) {
  const t = __read(p);
  if (t === null) continue;
  const lines = t.split("\\n");
  let full = false;
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i]) && __emit(p, i + 1, lines[i])) { full = true; break; }
  if (full) break;
}`;

/**
 * Searches the files matching `glob` line by line with a JavaScript regular expression, inside the sandbox, so a
 * runaway pattern stops at the tick budget. Matches are collected on the host as they are found, so the ones found
 * before a stop are kept.
 */
export async function grepFiles(
  files: FileAccess,
  pattern: string,
  o: { glob?: string; ignoreCase?: boolean },
): Promise<GrepResult> {
  const flags = o.ignoreCase ? "i" : "";
  try {
    new RegExp(pattern, flags); // compiling runs nothing; it only turns a syntax error into a readable one
  } catch (e) {
    return { error: `pattern is not a valid regular expression: ${errorText(e)}` };
  }
  const matches: GrepMatch[] = [];
  let searched = 0;
  let full = false;
  try {
    const outcome = await inSandbox((ctx, interrupted) => {
      defineGlobals(ctx, {
        __paths: () => ctx.newString(JSON.stringify(files.matching(o.glob ?? ""))),
        __read: (p) => {
          const t = files.text(ctx.getString(p));
          if (t === null) return ctx.null;
          searched++;
          return ctx.newString(t);
        },
        __emit: (p, n, l) => {
          const text = ctx.getString(l).trim();
          matches.push({
            path: ctx.getString(p),
            line: ctx.getNumber(n),
            text: text.length > MAX_GREP_LINE ? `${text.slice(0, MAX_GREP_LINE)}…` : text,
          });
          full = matches.length >= MAX_GREP_MATCHES;
          return full ? ctx.true : ctx.false;
        },
      });
      for (const [name, value] of [
        ["__pattern", pattern],
        ["__flags", flags],
      ] as const) {
        const h = ctx.newString(value);
        ctx.setProp(ctx.global, name, h);
        h.dispose();
      }
      const r = ctx.evalCode(GREP_CODE);
      if (r.error) {
        const err = ctx.dump(r.error) as unknown;
        r.error.dispose();
        return interrupted() ? ("stopped" as const) : { error: errorText(err) };
      }
      r.value.dispose();
      return "done" as const;
    });
    if (typeof outcome === "object") return outcome;
    const result: GrepResult = { matches, files_searched: searched };
    if (full) result.truncated = true;
    if (outcome === "stopped")
      result.stopped = "the search hit its time budget; narrow the glob or simplify the pattern";
    return result;
  } catch (e) {
    return { error: `search failed: ${errorText(e)}` };
  }
}

function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const o = e as { name?: unknown; message?: unknown };
    if (typeof o.message === "string") return `${typeof o.name === "string" ? o.name + ": " : ""}${o.message}`;
  }
  return typeof e === "string" ? e : (JSON.stringify(e) ?? "unknown error");
}
