import { describe, expect, it } from "vitest";
import { parseRoute } from "../../src/player/route";

describe("parseRoute", () => {
  it("opens /<handle>/<slug> as that augio, trailing slash or not", () => {
    const augio = {
      mode: "augio",
      handle: "fuszti",
      slug: "claude-code-setup",
      base: "/api/a/fuszti/claude-code-setup",
    };
    expect(parseRoute("/fuszti/claude-code-setup")).toEqual(augio);
    expect(parseRoute("/fuszti/claude-code-setup/")).toEqual(augio);
  });

  it("takes digits and inner hyphens, 2 to 40 characters per segment", () => {
    expect(parseRoute("/a-b/9-times-out-of-10")).toEqual({
      mode: "augio",
      handle: "a-b",
      slug: "9-times-out-of-10",
      base: "/api/a/a-b/9-times-out-of-10",
    });
    expect(parseRoute(`/${"h".repeat(40)}/${"s".repeat(40)}`).mode).toBe("augio");
    expect(parseRoute(`/${"h".repeat(41)}/slug`).mode).toBe("legacy");
  });

  it("keeps every other path on the legacy page", () => {
    for (const path of [
      "/",
      "/a",
      "/a/b/c",
      "/ab/bb/cc",
      "/api/x",
      "/Fuszti/x",
      "/index.html",
      "/fuszti/x.html",
      "/-a/bb",
      "/a/bb",
    ]) {
      expect(parseRoute(path)).toEqual({ mode: "legacy" });
    }
  });
});
