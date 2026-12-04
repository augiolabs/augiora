import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compilePart } from "../../src/scene/compile";
import { narrationMarkers, narrationTags, parseNarration } from "../../src/scene/narration";
import { MAX_EXCLAMATIONS_CAP, lintNarration } from "../../src/scene/style";
import { validatePart } from "../../src/scene/validate";
import { FakeTts } from "../../src/tts/fake";

const CPS = 15.5;

describe("audio tags in narration", () => {
  it("compiles <tag> to [tag] in the spoken text and keeps it out of captions", () => {
    const p = parseNarration("<warmly> Hi {WSL|W S L} now.[a]<lightly amused>Then done.");
    expect(p.spoken).toBe("[warmly] Hi W S L now. [lightly amused] Then done.");
    expect(p.captionWords.map((c) => c.caption)).toEqual(["Hi", "WSL", "now.", "Then", "done."]);
    for (const c of p.captionWords) expect(c.caption).not.toMatch(/warmly|amused|[[\]<>]/);
    expect(p.tags.map((t) => [t.tag, p.spoken.slice(t.spokenStart, t.spokenEnd)])).toEqual([
      ["warmly", "[warmly]"],
      ["lightly amused", "[lightly amused]"],
    ]);
  });

  it("puts a marker before or after a tag on the next spoken word", () => {
    for (const n of ["one [a]<curious> two", "one <curious>[a] two", "one <curious> [a]two"]) {
      const p = parseNarration(n);
      expect(p.markers.a).toBe(p.spoken.indexOf("two"));
    }
  });

  it("is not a marker and leaves marker names alone", () => {
    expect(narrationMarkers("<warmly> [a]one <curious> two")).toEqual(["a"]);
    expect(narrationTags("<warmly> [a]one <lightly amused> two")).toEqual(["warmly", "lightly amused"]);
  });

  it("does not shift marker, pause or caption timing when the provider times tag characters", async () => {
    const narration = "alpha <warmly> beta [one]<curious> gamma [pause1] delta";
    const { timed } = await compilePart(
      {
        title: "T",
        narration,
        scenes: [{ at: "one", elements: [{ type: "pill", x: 100, y: 200, text: "g", color: "ink", at: "s" }] }],
      },
      new FakeTts(),
      1,
      "u",
    );
    const spoken = parseNarration(narration).spoken;
    expect(timed.captions.map((c) => c.text)).toEqual(["alpha", "beta", "gamma", "delta"]);
    expect(timed.elements[0]!.t0).toBeCloseTo(spoken.indexOf("gamma") / CPS);
    expect(timed.pauses[0]).toBeCloseTo(spoken.indexOf("delta") / CPS);
    expect(timed.captions[1]!.t0).toBeCloseTo(spoken.indexOf("beta") / CPS);
  });
});

describe("lintNarration", () => {
  it("accepts the safe tags and a short description", () => {
    expect(
      lintNarration(
        "<warmly> a. <curious> b. <thoughtful> c. <lightly amused> d. <warm, conversational tone, faint amusement> e.",
      ),
    ).toEqual([]);
  });

  it("rejects posed tags", () => {
    for (const t of ["laughs", "woo", "mischievously", "laughing softly", "giggles"]) {
      expect(lintNarration(`<${t}> Hello.`).join("\n")).toContain(`<${t}>`);
    }
  });

  it("allows excited once per part", () => {
    expect(lintNarration("<excited> It works.")).toEqual([]);
    expect(lintNarration("<excited> It works. <excited> Again.").join("\n")).toMatch(/excited.*2 times/);
  });

  it("rejects long descriptions, more than two tags in a row and malformed tags", () => {
    expect(lintNarration("<warm and calm and slow and quiet and soft and kind> Hi.")).toHaveLength(1);
    expect(lintNarration("<warmly> <curious> Hi.")).toEqual([]);
    expect(lintNarration("<warmly> <curious> <thoughtful> Hi.").join("\n")).toMatch(/in a row/);
    expect(lintNarration("<Warmly> Hi.").join("\n")).toMatch(/lowercase/);
  });

  it("rejects capitals for emphasis but allows pairs and known acronyms", () => {
    expect(lintNarration("This is REALLY good.").join("\n")).toMatch(/"REALLY"/);
    expect(
      lintNarration("Use {WSL|W S L} with the API and {MCP|M C P} or the CLI. I am here. {CLAUDE.md|claude dot M D}."),
    ).toEqual([]);
  });

  it("allows at most one exclamation mark", () => {
    expect(lintNarration("It works!")).toEqual([]);
    expect(lintNarration("It works! Really!").join("\n")).toMatch(/2 exclamation marks/);
  });

  it("uses an augio's maxExclamations and keeps the house limit for a bad option", () => {
    expect(lintNarration("It works! Really!", { maxExclamations: 2 })).toEqual([]);
    expect(lintNarration("It works! Really! Again!", { maxExclamations: 2 }).join("\n")).toMatch(
      /3 exclamation marks; at most 2/,
    );
    expect(lintNarration("It works!", { maxExclamations: 0 }).join("\n")).toMatch(/1 exclamation mark; at most 0/);
    expect(lintNarration("It works! Really!", { maxExclamations: 1.5 }).join("\n")).toMatch(/at most 1/);
  });

  it("passes the augio limit through validatePart", () => {
    const input = { title: "T", narration: "[a]It works! Really!", scenes: [{ at: "a", elements: [] }] };
    const blocked = validatePart(input);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.errors.join("\n")).toMatch(/2 exclamation marks/);
    expect(validatePart(input, { maxExclamations: 2 }).ok).toBe(true);
  });

  it("names the same cap the narration style guide documents", () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "narration-style.md"), "utf8");
    expect(doc).toContain(`integer from 0 to ${MAX_EXCLAMATIONS_CAP}`);
  });

  it("rejects hype words", () => {
    for (const w of ["amazing", "Incredible", "game-changer", "mind-blowing", "insane"]) {
      expect(lintNarration(`This is ${w} stuff.`).join("\n")).toContain("hype word");
    }
    expect(lintNarration("This is plainly useful.")).toEqual([]);
  });

  it("runs as part of validatePart", () => {
    const r = validatePart({ title: "T", narration: "[a]This is AMAZING! Wow!", scenes: [{ at: "a", elements: [] }] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.filter((e) => e.startsWith("narration:"))).toHaveLength(3);
    }
  });
});
