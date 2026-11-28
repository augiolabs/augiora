/**
 * Token primitives with no Worker or D1 types, so Node scripts (scripts/admin.ts) can import them.
 * A token is `augio_<id>_<secret>`: the id (16 hex) finds the row, the secret (64 hex) is shown once and only its SHA-256 is stored.
 */
export type Scope = "read" | "publish" | "voice" | "tokens";
export const SCOPES: readonly Scope[] = ["read", "publish", "voice", "tokens"];

export const TOKEN_RE = /^augio_([0-9a-f]{16})_([0-9a-f]{64})$/;

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const randomHex = (bytes: number): string => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

export function newToken(): { id: string; secret: string; token: string } {
  const id = randomHex(8);
  const secret = randomHex(32);
  return { id, secret, token: `augio_${id}_${secret}` };
}

/** Hex SHA-256 of the secret, the only form that is stored. scripts/admin.ts hashes the same way. */
export async function hashSecret(secret: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))));
}

/** Compares two hex digests without stopping at the first difference. */
export function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
