import type { AuthoredPart } from "../../src/scene/types";

export function goodPart(extra: Partial<AuthoredPart> = {}): AuthoredPart {
  return {
    title: "A small idea",
    narration: "Here is [a]one idea.",
    scenes: [
      { at: "a", elements: [{ type: "text", at: "a", x: 100, y: 300, text: "One idea", size: 60, color: "ink" }] },
    ],
    ...extra,
  };
}

export function researchPart(): AuthoredPart {
  return goodPart({
    followup: { question: "q?", research: true, sources: [{ title: "Doc", url: "https://example.com/doc" }] },
  });
}

export const call = (name: string, args: unknown, id = `c-${name}`) => ({
  id,
  name,
  arguments: typeof args === "string" ? args : JSON.stringify(args),
});
