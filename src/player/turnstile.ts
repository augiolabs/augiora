/** Cloudflare Turnstile, explicit mode: the player renders the widget itself and asks for a fresh token per question. */

/** The slice of `window.turnstile` the player uses; api.js loaded with `render=explicit` defines it. */
export type TurnstileApi = {
  render(container: unknown, params: Record<string, unknown>): string;
  execute(id: string): void;
  reset(id: string): void;
  remove?(id: string): void;
};

/** What a fresh token costs the page; injected so the source runs in plain Node tests. */
export type TokenSourceDeps = {
  fetchFn: typeof fetch;
  loadApi: () => Promise<TurnstileApi>;
  /** Opaque element the widget renders into. */
  container: unknown;
  /** True while a token is pending; the widget only shows if Cloudflare needs the visitor. */
  show?: (visible: boolean) => void;
  /** The token for deployments with no widget configured (local dev). */
  fallbackToken: string;
  timeoutMs?: number;
};

/** What createTokenSource hands back: one call per question. */
export type TokenSource = { getToken(): Promise<string> };

/** api.js with `render=explicit` defines `window.turnstile` without rendering anything on its own. */
const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Appends the script once (reusing a tag the page already added) and resolves the api it defines. DOM-only. */
export function loadTurnstileApi(doc: Document, win: Window): Promise<TurnstileApi> {
  return new Promise((resolve, reject) => {
    // Only the real api counts: an element with id="turnstile" would also show up as window.turnstile.
    const defined = () => {
      const t = (win as { turnstile?: Partial<TurnstileApi> }).turnstile;
      return t && typeof t.render === "function" ? (t as TurnstileApi) : undefined;
    };
    const ready = defined();
    if (ready) {
      resolve(ready);
      return;
    }
    let script = doc.querySelector<HTMLScriptElement>(`script[src^="${SCRIPT_URL}"]`);
    if (!script) {
      script = doc.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.defer = true;
      doc.head.append(script);
    }
    script.addEventListener("load", () => {
      const api = defined();
      if (api) resolve(api);
      else reject(new Error("api.js loaded without defining turnstile"));
    });
    script.addEventListener("error", () => reject(new Error("api.js failed to load")));
  });
}

/** One per page: the site key is read once, the api and widget load and render once, every question gets its own token. */
export function createTokenSource(deps: TokenSourceDeps): TokenSource {
  const timeoutMs = deps.timeoutMs ?? 30000;
  const fetchFn = deps.fetchFn; // called as a plain function: the browser's fetch throws "Illegal invocation" when called as deps.fetchFn()
  let config: Promise<string> | null = null; // the site key, "" once and for all when there is none
  let api: Promise<TurnstileApi> | null = null; // loaded once, kept for the page's life
  let widget: string | null = null; // rendered once
  let pending: Promise<string> | null = null; // the token a concurrent question shares
  let settle: ((token: string) => void) | null = null; // the running challenge's resolution
  let stale = false; // the delivered token expired: the next call must refresh it

  /** GET /api/config once; a missing key, an empty key and a failure all stick as "". */
  async function siteKey(): Promise<string> {
    config ??= (async () => {
      try {
        const res = await fetchFn("/api/config", { cache: "no-store" });
        if (!res.ok) return "";
        const body = (await res.json()) as { turnstileSiteKey?: unknown };
        return typeof body.turnstileSiteKey === "string" ? body.turnstileSiteKey : "";
      } catch {
        return ""; // cached like a missing key: the fallback serves the rest of the page's life
      }
    })();
    return config;
  }

  /** One challenge: reset unless this is the first, execute, and wait for the widget's callback. */
  function challenge(ts: TurnstileApi, key: string): Promise<string> {
    return new Promise<string>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (token: string) => {
        clearTimeout(timer);
        settle = null;
        deps.show?.(false);
        resolve(token);
      };
      settle = done;
      deps.show?.(true);
      timer = setTimeout(() => done(""), timeoutMs); // no token in time: the Worker's 403 becomes "Could not send"
      try {
        if (widget === null) {
          widget = ts.render(deps.container, {
            sitekey: key,
            execution: "execute",
            appearance: "interaction-only", // nothing shows unless Cloudflare needs the visitor
            callback: (token: string) => settle?.(token),
            "error-callback": () => settle?.(""),
            "expired-callback": () => {
              stale = true; // past its 300 s life: the token must never be handed out again
            },
          });
        } else {
          ts.reset(widget); // a token is single use (and the stale flag says the last one expired): refresh
          stale = false;
        }
        ts.execute(widget);
      } catch {
        done(""); // a broken api fails this question; never throw
      }
    });
  }

  async function run(): Promise<string> {
    try {
      const key = await siteKey();
      if (!key) return deps.fallbackToken;
      api ??= deps.loadApi();
      return await challenge(await api, key);
    } catch {
      return ""; // never throw: "" becomes the Worker's 403 and the player's "Could not send"
    } finally {
      pending = null;
    }
  }

  return {
    /** A fresh single-use token, "" when none arrived, the fallback when no widget is configured. */
    getToken() {
      if (pending) return pending; // a question is already waiting: share its token
      const p = run();
      pending = p;
      return p;
    },
  };
}
