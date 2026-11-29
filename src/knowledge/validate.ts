/**
 * The knowledge bundle a creator uploads with a version (`knowledge.json`): any text the follow-up agent may read as
 * `knowledge/<path>`, such as a codebase. Pure and Web-API only, so the Worker checks it at publish and the creator CLI
 * checks it before any upload with the same verdict. Anything uploaded may be quoted publicly (docs/spec.md), so files
 * that usually hold secrets and the narrow shapes of well-known tokens are refused. Decided in
 * docs/superpowers/specs/2026-11-29-followup-file-tree-design.md.
 */

export const KNOWLEDGE_PATH = "knowledge.json";

export const KNOWLEDGE_LIMITS = {
  /** UTF-8 bytes of text across all files. Measured: augiora itself is 1.46 MB. */
  textBytes: 10_000_000,
  files: 5_000,
  fileBytes: 1_000_000,
  pathChars: 300,
} as const;

/** The bundle file itself may be larger than its text: JSON escapes and paths. */
export const KNOWLEDGE_FILE_BYTES = 12_000_000;

export type KnowledgeBundle = { format: 1; files: { path: string; text: string }[] };

export type KnowledgeVerdict = { ok: true; files: number; bytes: number } | { ok: false; errors: string[] };

const MAX_ERRORS = 50;

/** File names that usually hold secrets, matched on the last path segment. */
const SECRET_NAMES: { re: RegExp; what: string }[] = [
  { re: /^\.env(?!\.(?:example|sample|template|dist)$)(\..*)?$/, what: "an environment file" },
  { re: /^\.dev\.vars$/, what: "a Wrangler secrets file" },
  { re: /\.(pem|key)$/, what: "a key file" },
  { re: /^id_(rsa|dsa|ecdsa|ed25519)$/, what: "an SSH private key" },
];

/** Narrow shapes of real tokens; broad patterns would refuse test fixtures and dummy keys. */
const TOKENS: { re: RegExp; what: string }[] = [
  { re: new RegExp(["-----BEGIN ", "(?:[A-Z0-9]+ )*", "PRIVATE KEY-----"].join("")), what: "a private key" },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, what: "an AWS access key" },
  { re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/, what: "a GitHub token" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/, what: "a Slack token" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, what: "a Google API key" },
  { re: /\b(?:sk|rk)_live_[0-9A-Za-z]{24,}\b/, what: "a Stripe secret key" },
];

/** The refused file names and token kinds, as published in the contract (`worker/contract.ts`). */
export const REFUSED_NAMES = SECRET_NAMES.map(({ re, what }) => ({ pattern: re.source, what }));
export const TOKEN_KINDS = TOKENS.map((t) => t.what);

/** Why a path cannot be a knowledge file, or null. Upper case and dot folders are fine; `..`, empty segments are not. */
export function knowledgePathError(path: string): string | null {
  if (path.length === 0 || path.length > KNOWLEDGE_LIMITS.pathChars)
    return `path must be 1 to ${KNOWLEDGE_LIMITS.pathChars} characters`;
  // eslint-disable-next-line no-control-regex -- control characters in a path are what this rejects
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return "path has a control character or a backslash";
  if (path.startsWith("/")) return "path must be relative";
  for (const seg of path.split("/")) {
    if (seg === "" || seg === "." || seg === "..") return "path has an empty, . or .. segment";
  }
  const secret = secretName(path);
  if (secret) return `looks like ${secret}, which usually holds secrets; leave it out`;
  return null;
}

/** What kind of secret-holding file the path's name suggests (`an environment file`), or null. */
export function secretName(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return SECRET_NAMES.find((s) => s.re.test(name))?.what ?? null;
}

/** `path:line: looks like ...` for each line holding a known token shape. */
export function secretFindings(path: string, text: string): string[] {
  const out: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const hit = TOKENS.find((t) => t.re.test(lines[i]!));
    if (hit) out.push(`${path}:${i + 1}: looks like ${hit.what}`);
  }
  return out;
}

const utf8 = new TextEncoder();

export function validateKnowledge(x: unknown): KnowledgeVerdict {
  if (typeof x !== "object" || x === null || Array.isArray(x))
    return { ok: false, errors: ["must be an object: { format: 1, files: [...] }"] };
  const o = x as Record<string, unknown>;
  const unknown = Object.keys(o).find((k) => k !== "format" && k !== "files");
  if (unknown !== undefined) return { ok: false, errors: [`unknown key ${JSON.stringify(unknown)}`] };
  if (o.format !== 1) return { ok: false, errors: ["format must be 1"] };
  if (!Array.isArray(o.files)) return { ok: false, errors: ["files must be an array"] };
  if (o.files.length > KNOWLEDGE_LIMITS.files)
    return { ok: false, errors: [`${o.files.length} files, at most ${KNOWLEDGE_LIMITS.files}`] };

  const errors: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const [i, f] of o.files.entries()) {
    if (typeof f !== "object" || f === null || Array.isArray(f)) {
      errors.push(`files[${i}]: must be { path, text }`);
      continue;
    }
    const { path, text } = f as Record<string, unknown>;
    if (typeof path !== "string") {
      errors.push(`files[${i}]: path must be a string`);
      continue;
    }
    if (typeof text !== "string") {
      errors.push(`files[${i}]: text must be a string`);
      continue;
    }
    const bad = knowledgePathError(path);
    if (bad) {
      errors.push(`${path}: ${bad}`);
      continue;
    }
    if (seen.has(path)) {
      errors.push(`${path}: listed twice`);
      continue;
    }
    seen.add(path);
    if (text.includes("\u0000")) {
      errors.push(`${path}: holds a NUL character; only text files belong in knowledge`);
      continue;
    }
    const size = utf8.encode(text).length;
    bytes += size;
    if (size > KNOWLEDGE_LIMITS.fileBytes) {
      errors.push(`${path}: ${size} bytes, at most ${KNOWLEDGE_LIMITS.fileBytes}`);
      continue;
    }
    for (const s of secretFindings(path, text)) errors.push(`${s}; remove it before uploading`);
  }
  if (errors.length === 0 && bytes > KNOWLEDGE_LIMITS.textBytes)
    errors.push(`${bytes} bytes of text, at most ${KNOWLEDGE_LIMITS.textBytes}`);
  if (errors.length > MAX_ERRORS)
    return { ok: false, errors: [...errors.slice(0, MAX_ERRORS), `and ${errors.length - MAX_ERRORS} more errors`] };
  return errors.length ? { ok: false, errors } : { ok: true, files: seen.size, bytes };
}
