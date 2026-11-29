import { describe, expect, test } from "vitest";
import { MAX_GREPS, MAX_MODEL_CALLS, MAX_SCRIPTS, MAX_SEARCHES, TOOLS } from "../../src/agent/tools";
import { MAX_LIST, MAX_READ_LINES } from "../../src/agent/tree";
import { KNOWLEDGE_FILE_BYTES, KNOWLEDGE_LIMITS, KNOWLEDGE_PATH } from "../../src/knowledge/validate";
import { FONT_MENU } from "../../src/render/theme";
import { validatePart } from "../../src/scene/validate";
import { CONTRAST_FLOORS } from "../../src/theme/validate";
import { CONTENT_TYPES, LIMITS, contentTypeFor } from "../../worker/augio";
import { CONTRACT_VERSION, contract } from "../../worker/contract";
import { MAX_CURATED_BYTES, TEXT_FILE_BYTES } from "../../worker/creator-api";
import { routeRequest } from "../../worker/router";
import { DEFAULT_SPEAK_DAILY_LIMIT, MAX_SPEAK_CHARS } from "../../worker/speak";
import { makeEnv } from "./helpers";

describe("GET /api/contract", () => {
  test("is public JSON, not cached, and carries its version", async () => {
    const { env } = makeEnv();
    const res = await routeRequest(new Request("https://x.test/api/contract"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(contract());
    expect(contract().contract).toBe(CONTRACT_VERSION);
  });

  test("states the limits the Worker enforces, from the same constants", () => {
    const c = contract();
    expect(c.upload).toEqual({
      fileBytes: LIMITS.fileBytes,
      versionBytes: LIMITS.versionBytes,
      files: LIMITS.files,
      textFileBytes: TEXT_FILE_BYTES,
      contentTypes: CONTENT_TYPES,
      required: ["augio.json", "thread.json"],
    });
    for (const [ext, type] of Object.entries(c.upload.contentTypes)) expect(contentTypeFor(`a${ext}`)).toBe(type);
    expect(c.notes).toEqual({ folder: "curated/", totalBytes: MAX_CURATED_BYTES });
    expect(c.knowledge).toMatchObject({ file: KNOWLEDGE_PATH, bundleBytes: KNOWLEDGE_FILE_BYTES, ...KNOWLEDGE_LIMITS });
    expect(c.theme).toEqual({ fonts: FONT_MENU, contrastFloors: CONTRAST_FLOORS });
    expect(c.speak).toEqual({
      scope: "voice",
      maxChars: MAX_SPEAK_CHARS,
      dailyCallsDefault: DEFAULT_SPEAK_DAILY_LIMIT,
    });
    expect(c.followups).toMatchObject({
      maxModelCalls: MAX_MODEL_CALLS,
      maxSearches: MAX_SEARCHES,
      maxScripts: MAX_SCRIPTS,
      maxGreps: MAX_GREPS,
      readLines: MAX_READ_LINES,
      listPaths: MAX_LIST,
      tools: TOOLS.map((t) => t.name),
    });
  });

  test("lists exactly the element types the validator accepts, minus clips", () => {
    const r = validatePart({
      title: "t",
      narration: "[a] x",
      scenes: [{ at: "a", elements: [{ type: "zzz", at: "a" }] }],
    });
    if (r.ok) throw new Error("should fail");
    const listed = /use (.+)$/.exec(r.errors.find((e) => e.includes("unknown element type"))!)![1]!;
    const all = listed.replace(" or ", ", ").split(", ");
    expect(contract().followups.elements).toEqual(all.filter((t) => t !== "clip"));
  });
});
