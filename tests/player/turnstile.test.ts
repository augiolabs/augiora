import { describe, expect, it } from "vitest";
import { createTokenSource, loadTurnstileApi, type TurnstileApi } from "../../src/player/turnstile";

/** The fake widget: it records the calls and delivers whatever the test tells it to. */
function fakeWidget() {
  const ops: string[] = [];
  let container: unknown = null;
  let params: Record<string, unknown> = {};
  const api: TurnstileApi = {
    render: (c, p) => {
      ops.push("render");
      container = c;
      params = p;
      return "w1";
    },
    execute: (id) => ops.push(`execute:${id}`),
    reset: (id) => ops.push(`reset:${id}`),
    remove: (id) => ops.push(`remove:${id}`),
  };
  return {
    api,
    ops,
    container: () => container,
    params: () => params,
    deliver: (token: string) => (params.callback as (t: string) => void)(token),
    error: () => (params["error-callback"] as (code: number) => void)(600010),
    expire: () => (params["expired-callback"] as () => void)(),
  };
}

/** Vitest runs in plain Node (no jsdom), so the source gets fakes for /api/config, the script and the widget. */
function setup(opts: { key?: string; fail?: boolean; status?: number; timeoutMs?: number } = {}) {
  const widget = fakeWidget();
  let fetches = 0;
  let loads = 0;
  const shown: boolean[] = [];
  const fetchFn = (async (url: string | URL | Request) => {
    fetches++;
    expect(String(url)).toBe("/api/config");
    if (opts.fail) throw new Error("config unreachable");
    const body = JSON.stringify(opts.key === undefined ? {} : { turnstileSiteKey: opts.key });
    return new Response(body, { status: opts.status ?? 200 });
  }) as unknown as typeof fetch;
  const src = createTokenSource({
    fetchFn,
    loadApi: async () => {
      loads++;
      return widget.api;
    },
    container: "the-container",
    show: (visible) => shown.push(visible),
    fallbackToken: "fallback",
    timeoutMs: opts.timeoutMs,
  });
  /** Lets the config fetch, the api load and the render/execute calls run to completion. */
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));
  return { src, widget, ops: widget.ops, shown, flush, fetches: () => fetches, loads: () => loads };
}

describe("createTokenSource", () => {
  it("returns the fallback and never loads the script when the config has no site key", async () => {
    const s = setup({ key: undefined }); // {} — no turnstileSiteKey at all
    expect(await s.src.getToken()).toBe("fallback");
    expect(s.loads()).toBe(0);
    expect(s.shown).toEqual([]);
  });

  it("returns the fallback and never loads the script when the site key is the empty string", async () => {
    const s = setup({ key: "" });
    expect(await s.src.getToken()).toBe("fallback");
    expect(await s.src.getToken()).toBe("fallback");
    expect(s.loads()).toBe(0);
  });

  it("loads once, renders once with the documented params and resolves the token the widget delivers", async () => {
    const s = setup({ key: "site-key" });
    const p = s.src.getToken();
    await s.flush();
    expect(s.fetches()).toBe(1);
    expect(s.loads()).toBe(1);
    expect(s.widget.container()).toBe("the-container");
    const params = s.widget.params();
    expect(params.sitekey).toBe("site-key");
    expect(params.execution).toBe("execute");
    expect(params.appearance).toBe("interaction-only");
    expect(s.ops).toEqual(["render", "execute:w1"]);
    expect(s.shown).toEqual([true]);
    s.widget.deliver("tok1");
    expect(await p).toBe("tok1");
    expect(s.shown).toEqual([true, false]);
  });

  it("resets then executes for the second question and returns the new token", async () => {
    const s = setup({ key: "k" });
    const first = s.src.getToken();
    await s.flush();
    s.widget.deliver("tok1");
    expect(await first).toBe("tok1");
    const second = s.src.getToken();
    await s.flush();
    expect(s.ops).toEqual(["render", "execute:w1", "reset:w1", "execute:w1"]);
    s.widget.deliver("tok2");
    expect(await second).toBe("tok2");
    expect(s.fetches()).toBe(1); // /api/config is read once for the whole page
  });

  it("shares one pending promise between concurrent questions", async () => {
    const s = setup({ key: "k" });
    const a = s.src.getToken();
    const b = s.src.getToken();
    expect(b).toBe(a);
    await s.flush();
    expect(s.ops).toEqual(["render", "execute:w1"]); // one challenge, not two
    s.widget.deliver("tok1");
    expect(await a).toBe("tok1");
    expect(await b).toBe("tok1");
  });

  it("resolves an empty token when the widget reports an error", async () => {
    const s = setup({ key: "k" });
    const p = s.src.getToken();
    await s.flush();
    s.widget.error();
    expect(await p).toBe("");
    expect(s.shown).toEqual([true, false]);
  });

  it("resolves an empty token when no token arrives before the timeout", async () => {
    const s = setup({ key: "k", timeoutMs: 20 });
    expect(await s.src.getToken()).toBe("");
    expect(s.ops).toEqual(["render", "execute:w1"]);
  });

  it("returns the fallback for good when /api/config fails or answers non-ok, without refetching", async () => {
    const unreachable = setup({ fail: true });
    expect(await unreachable.src.getToken()).toBe("fallback");
    expect(await unreachable.src.getToken()).toBe("fallback");
    expect(unreachable.fetches()).toBe(1);
    expect(unreachable.loads()).toBe(0);
    const down = setup({ status: 404 });
    expect(await down.src.getToken()).toBe("fallback");
    expect(down.fetches()).toBe(1);
    expect(down.loads()).toBe(0);
  });

  it("refreshes after the delivered token expires", async () => {
    const s = setup({ key: "k" });
    const first = s.src.getToken();
    await s.flush();
    s.widget.deliver("tok1");
    await first;
    s.widget.expire();
    const second = s.src.getToken();
    await s.flush();
    expect(s.ops).toEqual(["render", "execute:w1", "reset:w1", "execute:w1"]);
    s.widget.deliver("tok2");
    expect(await second).toBe("tok2");
  });
});

describe("createTokenSource and the browser's fetch", () => {
  it("calls fetchFn as a plain function, because window.fetch throws 'Illegal invocation' when called as a method", async () => {
    let receiver: unknown = "unset";
    const fetchFn = function (this: unknown) {
      receiver = this;
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    } as unknown as typeof fetch;
    const src = createTokenSource({
      fetchFn,
      loadApi: async () => {
        throw new Error("not needed");
      },
      container: {},
      fallbackToken: "fb",
    });
    expect(await src.getToken()).toBe("fb");
    expect(receiver).toBeUndefined();
  });
});

describe("loadTurnstileApi", () => {
  type FakeWin = { turnstile?: unknown };
  /** Just enough DOM for the loader: a head that "loads" the script when it is appended. */
  function dom(win: FakeWin, onLoad: () => void) {
    const listeners: Record<string, () => void> = {};
    const script = {
      src: "",
      async: false,
      defer: false,
      addEventListener: (ev: string, fn: () => void) => (listeners[ev] = fn),
    };
    const appended: unknown[] = [];
    const doc = {
      querySelector: () => null,
      createElement: () => script,
      head: { append: (el: unknown) => (appended.push(el), setTimeout(() => (onLoad(), listeners.load?.()), 0)) },
    };
    return { doc: doc as unknown as Document, win: win as unknown as Window, appended, script };
  }

  it("is not fooled by an element id that shadows window.turnstile, and resolves the real api after the script loads", async () => {
    const real = { render: () => "w", execute: () => {}, reset: () => {} };
    const win: FakeWin = { turnstile: { tagName: "DIV" } }; // <div id="turnstile"> as a named window property
    const { doc, win: w, appended, script } = dom(win, () => (win.turnstile = real));
    await expect(loadTurnstileApi(doc, w)).resolves.toBe(real);
    expect(appended).toHaveLength(1);
    expect(script.src).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
  });

  it("resolves at once when the real api is already there", async () => {
    const real = { render: () => "w", execute: () => {}, reset: () => {} };
    const { doc, win, appended } = dom({ turnstile: real }, () => {});
    await expect(loadTurnstileApi(doc, win)).resolves.toBe(real);
    expect(appended).toHaveLength(0);
  });
});
