import { describe, expect, it } from "vitest";
import { browserStorage, createSessionStore, type SessionStoreDeps } from "../../src/player/session";

const DAY = 86_400;
const MONTH = DAY * 30;
const BASE = "/api/a/fuszti/claude-code-setup";

/** A storage double: a Map behind getItem/setItem, optionally throwing like a blocked localStorage. */
function fakeStorage(throwing = false) {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string): string | null => {
      if (throwing) throw new Error("storage blocked");
      return map.get(key) ?? null;
    },
    setItem: (key: string, value: string): void => {
      if (throwing) throw new Error("storage blocked");
      map.set(key, value);
    },
  };
}

/** The /session endpoint answering the given tokens in order, recording every request. */
function fakeSessionFetch(tokens: string[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  let minted = 0;
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const token = tokens[minted++] ?? `s1.fallback.${MONTH}.sig`;
    return new Response(JSON.stringify({ token }), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

/** The Turnstile token a mint spends, counted so a reuse must skip it. */
function fakeTurnstile() {
  let calls = 0;
  return { calls: () => calls, get: async (): Promise<string> => `cf-${++calls}` };
}

function setup(
  tokens: string[] = [`s1.sid.${MONTH}.sig`],
  o: { storage?: ReturnType<typeof fakeStorage>; now?: () => Date } = {},
) {
  const storage = o.storage ?? fakeStorage();
  const fetch = fakeSessionFetch(tokens);
  const turnstile = fakeTurnstile();
  const store = createSessionStore({
    storage,
    fetchFn: fetch.f,
    now: o.now ?? (() => new Date(0)),
  } satisfies SessionStoreDeps);
  return { store, storage, calls: fetch.calls, turnstile };
}

describe("createSessionStore", () => {
  it("calls fetch as a plain function, not as a method of its options (the browser throws Illegal invocation otherwise)", async () => {
    let receiver: unknown = "unset";
    const f = function (this: unknown): Promise<Response> {
      receiver = this;
      return Promise.resolve(new Response(JSON.stringify({ token: `s1.sid.${MONTH}.sig` }), { status: 200 }));
    } as unknown as typeof fetch;
    const store = createSessionStore({ storage: fakeStorage(), fetchFn: f, now: () => new Date(0) });
    await store.get(BASE, async () => "cf");
    expect(receiver).toBeUndefined();
  });

  it("mints once and reuses the token on the next get", async () => {
    const { store, calls, turnstile, storage } = setup();
    const first = await store.get(BASE, turnstile.get);
    const second = await store.get(BASE, turnstile.get);
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
    expect(turnstile.calls()).toBe(1);
    expect(storage.map.get(`augio.session:${BASE}`)).toBe(first); // stored under the documented key
  });

  it("POSTs <base>/session carrying the Turnstile token header", async () => {
    const { store, calls, turnstile } = setup();
    await store.get(BASE, turnstile.get);
    expect(calls[0]?.url).toBe(`${BASE}/session`);
    expect(calls[0]?.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>)["x-turnstile-token"]).toBe("cf-1");
  });

  it("a fresh page reads the stored token without minting again", async () => {
    const storage = fakeStorage();
    const turnstile = fakeTurnstile();
    const first = createSessionStore({
      storage,
      fetchFn: fakeSessionFetch([`s1.sid.${MONTH}.sig`]).f,
      now: () => new Date(0),
    });
    const token = await first.get(BASE, turnstile.get);
    const again = fakeSessionFetch([`s1.other.${MONTH}.sig`]); // would answer a different token
    const reloaded = createSessionStore({ storage, fetchFn: again.f, now: () => new Date(0) });
    expect(await reloaded.get(BASE, turnstile.get)).toBe(token);
    expect(again.calls).toHaveLength(0); // the stored token served the reload
    expect(turnstile.calls()).toBe(1); // one challenge for both pages
  });

  it("mints a new token when under a day of the old one's life remains", async () => {
    let sec = 0;
    const { store, calls, turnstile } = setup([`s1.old.${MONTH}.sig`, `s1.new.${2 * MONTH}.sig`], {
      now: () => new Date(sec * 1000),
    });
    const first = await store.get(BASE, turnstile.get);
    sec = MONTH - DAY / 2; // 28.5 days in: half a day of the old token remains
    expect(store.peek(BASE)).toBeNull();
    const second = await store.get(BASE, turnstile.get);
    expect(second).not.toBe(first);
    expect(calls).toHaveLength(2);
  });

  it("counts an unparsable stored token as expired and mints a new one", async () => {
    const storage = fakeStorage();
    storage.map.set(`augio.session:${BASE}`, "x.y.9999999999"); // a number, but not a minted s1 token
    const { store, turnstile } = setup([`s1.sid.${MONTH}.sig`], { storage });
    expect(store.peek(BASE)).toBeNull();
    expect(await store.get(BASE, turnstile.get)).toBe(`s1.sid.${MONTH}.sig`);
  });

  it("keeps working when storage throws, reusing the token within the page", async () => {
    const { store, calls, turnstile } = setup([`s1.sid.${MONTH}.sig`], { storage: fakeStorage(true) });
    const first = await store.get(BASE, turnstile.get);
    const second = await store.get(BASE, turnstile.get);
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
    expect(store.peek(BASE)).toBe(first);
  });

  it("shares one request between concurrent gets", async () => {
    const { store, calls, turnstile } = setup();
    const [a, b] = await Promise.all([store.get(BASE, turnstile.get), store.get(BASE, turnstile.get)]);
    expect(b).toBe(a);
    expect(calls).toHaveLength(1);
    expect(turnstile.calls()).toBe(1);
  });

  it("rejects on a non-OK response, and the next get tries again", async () => {
    const f = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    const turnstile = fakeTurnstile();
    const store = createSessionStore({ storage: fakeStorage(), fetchFn: f, now: () => new Date(0) });
    await expect(store.get(BASE, turnstile.get)).rejects.toBeInstanceOf(Error);
    await expect(store.get(BASE, turnstile.get)).rejects.toBeInstanceOf(Error);
    expect(turnstile.calls()).toBe(2); // a failed mint leaves nothing cached
  });

  it("peek never fetches: null before the mint, the token after", async () => {
    const { store, calls, turnstile } = setup();
    expect(store.peek(BASE)).toBeNull();
    const token = await store.get(BASE, turnstile.get);
    expect(store.peek(BASE)).toBe(token);
    expect(calls).toHaveLength(1);
  });

  it("keeps each augio's session to itself", async () => {
    const other = "/api/a/fuszti/another-augio";
    const { store, calls, turnstile } = setup([`s1.one.${MONTH}.sig`, `s1.two.${MONTH}.sig`]);
    const one = await store.get(BASE, turnstile.get);
    const two = await store.get(other, turnstile.get);
    expect(two).not.toBe(one);
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/session`, `${other}/session`]);
    expect(store.peek(BASE)).toBe(one);
    expect(store.peek(other)).toBe(two);
  });
});

describe("browserStorage", () => {
  it("falls back to a store that remembers nothing when touching localStorage throws", () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("denied");
      },
    });
    try {
      const s = browserStorage();
      s.setItem("k", "v");
      expect(s.getItem("k")).toBeNull();
    } finally {
      if (had) Object.defineProperty(globalThis, "localStorage", had);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});
