import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_SLUG, curatedFor } from "../../worker/content";

const AGUS = {
  "stand-in": [{ id: "post", text: "stand-in post" }],
  other: [
    { id: "post", text: "other post" },
    { id: "notes", text: "background" },
  ],
};

describe("curatedFor", () => {
  it("defaults to the stand-in", () => {
    expect(DEFAULT_SLUG).toBe("stand-in");
    expect(curatedFor({}, AGUS)).toEqual(AGUS["stand-in"]);
    expect(curatedFor({ AGU_SLUG: "" }, AGUS)).toEqual(AGUS["stand-in"]);
  });

  it("selects the agu named by AGU_SLUG, with its extra background files", () => {
    expect(curatedFor({ AGU_SLUG: "other" }, AGUS).map((d) => d.id)).toEqual(["post", "notes"]);
  });

  it("throws on an unknown slug instead of answering from nothing", () => {
    expect(() => curatedFor({ AGU_SLUG: "nope" }, AGUS)).toThrow(/nope/);
  });

  it("the generated index holds the stand-in post", () => {
    const docs = curatedFor({});
    expect(docs[0]).toEqual({ id: "post", text: readFileSync("content/stand-in/source.md", "utf8") });
  });
});
