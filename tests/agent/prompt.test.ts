import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT } from "../../src/agent/prompt";
import { MAX_MODEL_CALLS } from "../../src/agent/tools";

describe("SYSTEM_PROMPT", () => {
  it("tells the model the real turn cap", () => {
    expect(SYSTEM_PROMPT).toContain(`at most ${MAX_MODEL_CALLS} model turns`);
  });

  it("says what the validator enforces about markers and colours, so the model does not burn turns on them", () => {
    // scene.at must be a real narration marker; only element at/until may use the reserved s and end.
    expect(SYSTEM_PROMPT).toMatch(/scene\.at is a marker name from the narration and never s or end/);
    expect(SYSTEM_PROMPT).toMatch(/element at\/until is a marker name from the narration, or the reserved s/);
    // code and photo elements take no colour.
    expect(SYSTEM_PROMPT).toMatch(/With maxWidth the text wraps on spaces/);
    expect(SYSTEM_PROMPT).toMatch(/code \{[^}]*\}[^:]*\(no color\)/);
    expect(SYSTEM_PROMPT).toMatch(/photo \{.*\(no color\)/);
  });
});
