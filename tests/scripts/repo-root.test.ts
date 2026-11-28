import { describe, expect, it } from "vitest";
import { repoRoot } from "../../scripts/repo-root.mjs";

describe("repoRoot", () => {
  it("decodes a space in the path", () => {
    expect(repoRoot("file:///tmp/My%20Projects/agu/scripts/x.mjs")).toBe("/tmp/My Projects/agu");
  });

  it("keeps a path without spaces", () => {
    expect(repoRoot("file:///workspace/agu/scripts/run-ts.mjs")).toBe("/workspace/agu");
  });
});
