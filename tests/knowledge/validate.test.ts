import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_LIMITS, knowledgePathError, secretFindings, validateKnowledge } from "../../src/knowledge/validate";

const bundle = (files: { path: string; text: string }[]) => ({ format: 1, files });
// Built at runtime so this file never holds a token shape itself (the repo scan below would find it).
const AWS = `AKIA${"IOSFODNN7EXAMPLE"}`;
const KEY_HEADER = `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----`;

describe("validateKnowledge", () => {
  it("accepts text files with upper-case names, dot folders and deep paths", () => {
    const v = validateKnowledge(
      bundle([
        { path: "README.md", text: "# Hi" },
        { path: ".github/workflows/main.yml", text: "on: push" },
        { path: "src/agent/loop.ts", text: "export {};\n" },
      ]),
    );
    expect(v).toEqual({ ok: true, files: 3, bytes: 4 + 8 + 11 });
  });

  it("refuses a wrong shape with a readable error", () => {
    expect(validateKnowledge([])).toEqual({ ok: false, errors: ["must be an object: { format: 1, files: [...] }"] });
    expect(validateKnowledge({ format: 2, files: [] })).toEqual({ ok: false, errors: ["format must be 1"] });
    expect(validateKnowledge({ format: 1, files: [], extra: 1 })).toEqual({
      ok: false,
      errors: ['unknown key "extra"'],
    });
    expect(validateKnowledge(bundle([{ path: "a.md", text: 3 } as never]))).toEqual({
      ok: false,
      errors: ["files[0]: text must be a string"],
    });
  });

  it("refuses binary text, duplicate paths and files over the caps", () => {
    const v = validateKnowledge(
      bundle([
        { path: "a.bin", text: "x\u0000y" },
        { path: "b.md", text: "one" },
        { path: "b.md", text: "two" },
        { path: "big.txt", text: "x".repeat(KNOWLEDGE_LIMITS.fileBytes + 1) },
      ]),
    );
    expect(v).toEqual({
      ok: false,
      errors: [
        "a.bin: holds a NUL character; only text files belong in knowledge",
        "b.md: listed twice",
        `big.txt: ${KNOWLEDGE_LIMITS.fileBytes + 1} bytes, at most ${KNOWLEDGE_LIMITS.fileBytes}`,
      ],
    });
  });

  it("caps the number of files and the total text", () => {
    const many = validateKnowledge(
      bundle(Array.from({ length: KNOWLEDGE_LIMITS.files + 1 }, (_, i) => ({ path: `f${i}.md`, text: "" }))),
    );
    expect(many).toEqual({
      ok: false,
      errors: [`${KNOWLEDGE_LIMITS.files + 1} files, at most ${KNOWLEDGE_LIMITS.files}`],
    });
    const chunk = "y".repeat(KNOWLEDGE_LIMITS.fileBytes);
    const n = Math.floor(KNOWLEDGE_LIMITS.textBytes / KNOWLEDGE_LIMITS.fileBytes) + 1;
    const total = validateKnowledge(bundle(Array.from({ length: n }, (_, i) => ({ path: `p${i}.txt`, text: chunk }))));
    expect(total).toEqual({
      ok: false,
      errors: [`${n * KNOWLEDGE_LIMITS.fileBytes} bytes of text, at most ${KNOWLEDGE_LIMITS.textBytes}`],
    });
  });

  it("reports at most 50 errors, then how many more", () => {
    const v = validateKnowledge(bundle(Array.from({ length: 60 }, (_, i) => ({ path: `../x${i}`, text: "" }))));
    if (v.ok) throw new Error("should fail");
    expect(v.errors).toHaveLength(51);
    expect(v.errors.at(-1)).toBe("and 10 more errors");
  });
});

describe("knowledgePathError", () => {
  it("refuses absolute, parent, empty and dot segments, backslashes and long paths", () => {
    for (const p of [
      "/etc/passwd",
      "../x",
      "a/../b",
      "a//b",
      "./a",
      "a/./b",
      "a\\b",
      "a/",
      "",
      "x".repeat(301),
      "a\u0001b",
    ])
      expect([p, knowledgePathError(p)]).toEqual([p, expect.any(String)]);
    expect(knowledgePathError("src/A b/C.ts")).toBeNull();
  });

  it("refuses files that usually hold secrets, wherever they are", () => {
    for (const p of [
      ".env",
      "app/.env.local",
      "certs/server.pem",
      "deploy.key",
      "home/id_rsa",
      "id_ed25519",
      ".dev.vars",
    ])
      expect([p, knowledgePathError(p)]).toEqual([p, expect.stringMatching(/secrets/)]);
    expect(knowledgePathError("id_rsa.pub")).toBeNull();
    expect(knowledgePathError(".env.example")).toBeNull();
    expect(knowledgePathError("app/.env.sample")).toBeNull();
    expect(knowledgePathError("docs/env.md")).toBeNull();
  });
});

describe("secretFindings", () => {
  it("names the path, line and kind of each narrow token shape", () => {
    const text = [
      "ok line",
      KEY_HEADER,
      `aws = ${AWS}`,
      `gh = ghp_${"a".repeat(36)}`,
      `slack = xoxb-${"1".repeat(12)}`,
      `google = AIza${"B".repeat(35)}`,
      `stripe = sk_live_${"c".repeat(24)}`,
    ].join("\n");
    expect(secretFindings("conf.ts", text)).toEqual([
      "conf.ts:2: looks like a private key",
      "conf.ts:3: looks like an AWS access key",
      "conf.ts:4: looks like a GitHub token",
      "conf.ts:5: looks like a Slack token",
      "conf.ts:6: looks like a Google API key",
      "conf.ts:7: looks like a Stripe secret key",
    ]);
  });

  it("passes augiora's own text files, test secrets and dummy keys included", () => {
    const paths = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
    const found: string[] = [];
    for (const p of paths) {
      let text: string;
      try {
        text = readFileSync(p, "utf8");
      } catch {
        continue;
      }
      if (!text.includes("\u0000")) found.push(...secretFindings(p, text));
    }
    expect(found).toEqual([]);
  });

  it("makes a bundle with a token invalid, naming the line", () => {
    expect(validateKnowledge(bundle([{ path: "x.ts", text: `a\n${AWS}` }]))).toEqual({
      ok: false,
      errors: ["x.ts:2: looks like an AWS access key; remove it before uploading"],
    });
  });
});
