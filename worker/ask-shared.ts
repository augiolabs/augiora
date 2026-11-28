import { MAX_TEXT } from "./limits";

/** The pieces of reading a question that the single-augio and the per-augio ask handlers share. */
export const MAX_JSON_BYTES = 16 * 1024;

export function contextOf(req: Request): { part: number; second: number } | null {
  const part = Number(req.headers.get("x-agu-part"));
  const second = Number(req.headers.get("x-agu-second"));
  if (!Number.isInteger(part) || part < 1 || !Number.isFinite(second) || second < 0 || second > 86_400) return null;
  return { part, second };
}

/** Reads the body up to a byte cap; null when it is larger. */
export async function readCapped(req: Request, cap: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export const validText = (t: unknown): string | null => (typeof t === "string" && t.trim() !== "" && t.trim().length <= MAX_TEXT ? t.trim() : null);

