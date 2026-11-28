/** A private reading session: one token per augio, minted behind a Turnstile challenge and kept for its month of life. */

const DAY_MS = 86_400_000;

export type SessionStoreDeps = {
  storage: Pick<Storage, "getItem" | "setItem">;
  fetchFn: typeof fetch;
  now?: () => Date;
};

export type SessionStore = {
  get(base: string, turnstileToken: () => Promise<string>): Promise<string>;
  peek(base: string): string | null;
};

/** The token's life left in ms, or a negative number when it is not the minted `s1.<sid>.<expEpochSec>.<sig>` shape. */
function remainingMs(token: string, now: Date): number {
  if (!token.startsWith("s1.")) return -1; // not the minted shape: counts as expired
  const exp = Number(token.split(".")[2]);
  return Number.isFinite(exp) ? exp * 1000 - now.getTime() : -1;
}

export function createSessionStore(o: SessionStoreDeps): SessionStore {
  const now = o.now ?? (() => new Date());
  const { fetchFn } = o; // called bare: window.fetch throws "Illegal invocation" when it runs as a method of another object
  const memory = new Map<string, string>(); // the page's copy; the whole store once storage proves unusable
  const pending = new Map<string, Promise<string>>(); // one mint per base, however many callers wait on it
  let storageBroken = false;

  const key = (base: string) => `augio.session:${base}`;

  /** The stored token, from memory once storage is unusable. */
  function readStored(base: string): string | null {
    if (storageBroken) return memory.get(base) ?? null;
    try {
      return o.storage.getItem(key(base));
    } catch {
      storageBroken = true; // blocked, full or gone: memory serves the rest of the page's life
      return memory.get(base) ?? null;
    }
  }

  /** Keeps the page's copy and tries storage; a storage failure only breaks the flag. */
  function writeStored(base: string, token: string): void {
    memory.set(base, token);
    if (storageBroken) return;
    try {
      o.storage.setItem(key(base), token);
    } catch {
      storageBroken = true;
    }
  }

  /** The token on hand for this base while more than a day of its life remains, else null. */
  function onHand(base: string): string | null {
    const at = now();
    const mem = memory.get(base);
    if (mem && remainingMs(mem, at) > DAY_MS) return mem;
    const stored = readStored(base);
    return stored && remainingMs(stored, at) > DAY_MS ? stored : null;
  }

  /** One mint: the Turnstile token proves a human, the response's token is the session. */
  async function mint(base: string, turnstileToken: () => Promise<string>): Promise<string> {
    const res = await fetchFn(`${base}/session`, {
      method: "POST",
      headers: { "x-turnstile-token": await turnstileToken() },
    });
    if (!res.ok) throw new Error(`session ${res.status}`);
    const body = (await res.json().catch(() => null)) as { token?: unknown } | null;
    if (!body || typeof body.token !== "string" || !body.token) throw new Error("session response without a token");
    writeStored(base, body.token);
    return body.token;
  }

  return {
    async get(base, turnstileToken) {
      const cached = onHand(base);
      if (cached) return cached;
      let p = pending.get(base);
      if (!p) {
        p = mint(base, turnstileToken).finally(() => pending.delete(base)); // a failure is not cached: the next get retries
        pending.set(base, p);
      }
      return p;
    },
    peek(base) {
      return onHand(base);
    },
  };
}

/** localStorage, or a stand-in that remembers nothing when the browser blocks it (even touching the global can throw). */
export function browserStorage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    return localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}
