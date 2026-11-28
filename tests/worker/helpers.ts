import { makeD1 } from "./d1";
import type { Env } from "../../worker/env";

export const MAIN_PARTS = [1, 2, 3].map((n) => ({
  n,
  title: `Main ${n}`,
  kind: "main",
  audioUrl: `/feed/part-${n}.wav`,
}));

type StoredObject = { body: Uint8Array; contentType?: string; customMetadata: Record<string, string> };

const hexOf = (b: ArrayBuffer): string =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** A small R2 stand-in: stream or buffer bodies, the `sha256` put option (verified like R2 does), custom metadata, ranges, list and delete. */
export function makeR2() {
  const store = new Map<string, StoredObject>();
  const meta = (key: string, o: StoredObject) => ({
    key,
    size: o.body.length,
    httpMetadata: { contentType: o.contentType },
    customMetadata: o.customMetadata,
  });
  const r2 = {
    store,
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | ReadableStream | string,
      opts?: {
        httpMetadata?: { contentType?: string };
        customMetadata?: Record<string, string>;
        sha256?: string | ArrayBuffer;
      },
    ) {
      const body =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof ReadableStream
            ? new Uint8Array(await new Response(value).arrayBuffer())
            : new Uint8Array(value as ArrayBuffer);
      if (opts?.sha256 !== undefined) {
        const want = typeof opts.sha256 === "string" ? opts.sha256 : hexOf(opts.sha256);
        if (hexOf(await crypto.subtle.digest("SHA-256", body)) !== want.toLowerCase())
          throw new Error("put: The SHA-256 checksum you specified did not match what we received.");
      }
      store.set(key, {
        body,
        contentType: opts?.httpMetadata?.contentType,
        customMetadata: opts?.customMetadata ?? {},
      });
      return meta(key, store.get(key)!);
    },
    async get(key: string, opts?: { range?: { offset: number; length: number } }) {
      const o = store.get(key);
      if (!o) return null;
      const body = opts?.range ? o.body.slice(opts.range.offset, opts.range.offset + opts.range.length) : o.body;
      return {
        ...meta(key, o),
        body: new Blob([body as Uint8Array<ArrayBuffer>]).stream(),
        arrayBuffer: async () => body.slice().buffer,
        text: async () => new TextDecoder().decode(body),
        json: async () => JSON.parse(new TextDecoder().decode(body)) as unknown,
      };
    },
    async head(key: string) {
      const o = store.get(key);
      return o ? meta(key, o) : null;
    },
    /** Set to a number to make `list` return at most that many objects per page, like R2 does with `include`. */
    listPageCap: undefined as number | undefined,
    async list(opts?: { prefix?: string; limit?: number; cursor?: string; include?: string[] }) {
      const keys = [...store.keys()].filter((k) => k.startsWith(opts?.prefix ?? "")).sort();
      const from = opts?.cursor ? Number(opts.cursor) : 0;
      const size = Math.min(opts?.limit ?? 1000, r2.listPageCap ?? Infinity);
      const page = keys.slice(from, from + size);
      const more = from + size < keys.length;
      return {
        objects: page.map((k) => meta(k, store.get(k)!)),
        truncated: more,
        cursor: more ? String(from + size) : undefined,
        delimitedPrefixes: [] as string[],
      };
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  };
  return r2;
}

export function makeEnv(over: Partial<Env> = {}) {
  const created: { id: string }[] = [];
  const db = makeD1();
  const r2 = makeR2();
  const env = {
    DB: db,
    AUDIO: r2 as unknown as R2Bucket,
    ASSETS: {
      fetch: async () => Response.json({ version: 1, parts: MAIN_PARTS }),
    } as unknown as Fetcher,
    WORKFLOW: {
      create: async (o: { id: string }) => {
        created.push(o);
        return { id: o.id };
      },
    } as unknown as Workflow<{ id: string }>,
    USE_FAKES: "true",
    ...over,
  } satisfies Env;
  return { env: env as Env, db, r2, created };
}

export const okTurnstile: typeof fetch = async () => Response.json({ success: true });
export const badTurnstile: typeof fetch = async () => Response.json({ success: false });

export function askReq(body: unknown, headers: Record<string, string> = {}, ip = "1.2.3.4"): Request {
  return new Request("https://x.test/api/ask", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-agu-part": "1",
      "x-agu-second": "4.5",
      "x-turnstile-token": "tok",
      "cf-connecting-ip": ip,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
