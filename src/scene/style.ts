import { TAG_PATTERN, narrationTags, parseNarration } from "./narration";

/** Audio tags from docs/narration-style.md that may be used freely. */
export const SAFE_TAGS = ["warmly", "curious", "thoughtful", "lightly amused"];
/** Allowed at most once per part, at the real payoff. */
export const RATIONED_TAG = "excited";
/** Posed emotion that listeners hear as fake; rejected anywhere in a tag. */
const BANNED_TAG_WORDS = /\b(laugh\w*|chuckl\w*|giggl\w*|woo\w*|mischiev\w*|shout\w*|scream\w*|sarcas\w*)\b/;
/** A short description such as `warm, conversational tone, faint amusement`. */
const MAX_TAG_WORDS = 6;
const MAX_TAG_CHARS = 48;
/** At most this many tags directly after each other. */
const MAX_ADJACENT_TAGS = 2;

export const HYPE_WORDS = [
  "amazing",
  "incredible",
  "game-changer",
  "game changer",
  "mind-blowing",
  "mind blowing",
  "insane",
];
/** Acronyms that may stay upper case outside a `{written|spoken}` pair. */
export const KNOWN_ACRONYMS = [
  "AI",
  "API",
  "CLI",
  "CSS",
  "CSV",
  "HTML",
  "HTTP",
  "HTTPS",
  "JSON",
  "LLM",
  "MCP",
  "OK",
  "PR",
  "SDK",
  "SQL",
  "TTS",
  "UI",
  "URL",
];
/** House default: at most one exclamation mark per part. */
export const MAX_EXCLAMATIONS = 1;
/**
 * Highest `style.maxExclamations` an augio.json may set. High enough that an energetic part (a few bangs, which
 * is why the house default is overridable) is never clipped, and low enough that a typo cannot switch the check off.
 */
export const MAX_EXCLAMATIONS_CAP = 32;

/** A non-negative integer override, or the house limit. Anything else keeps the default, so a bad option cannot turn the check off. */
function exclamationAllowance(n: number | undefined): number {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return MAX_EXCLAMATIONS;
  return n;
}

/** Problems with a tag's wording, or none. */
export function tagProblem(tag: string): string | undefined {
  if (SAFE_TAGS.includes(tag) || tag === RATIONED_TAG) return undefined;
  const banned = tag.match(BANNED_TAG_WORDS);
  if (banned) return `<${tag}>: "${banned[1]}" sounds posed; use <warmly>, <curious>, <thoughtful> or <lightly amused>`;
  if (tag.split(/[\s,]+/).filter(Boolean).length > MAX_TAG_WORDS || tag.length > MAX_TAG_CHARS) {
    return `<${tag}>: a descriptive tag has at most ${MAX_TAG_WORDS} words and ${MAX_TAG_CHARS} characters`;
  }
  return undefined;
}

/**
 * Narration style rules from docs/narration-style.md; returns one message per problem.
 * `maxExclamations` is the augio's style.maxExclamations; omitted means MAX_EXCLAMATIONS.
 */
export function lintNarration(narration: string, opts: { maxExclamations?: number } = {}): string[] {
  const errors: string[] = [];
  const tags = narrationTags(narration);
  for (const t of tags) {
    const p = tagProblem(t);
    if (p) errors.push(p);
  }
  const excited = tags.filter((t) => /\bexcited\b/.test(t)).length;
  if (excited > 1) errors.push(`<excited> is used ${excited} times; at most once per part, at the real payoff`);
  const parsed = parseNarration(narration);
  let run = 0;
  let prevEnd = -2;
  for (const t of parsed.tags) {
    run = t.spokenStart === prevEnd + 1 ? run + 1 : 1;
    prevEnd = t.spokenEnd;
    if (run === MAX_ADJACENT_TAGS + 1)
      errors.push(`more than ${MAX_ADJACENT_TAGS} audio tags in a row near <${t.tag}>`);
  }
  if (/<[^<>]*>/.test(narration.replace(new RegExp(TAG_PATTERN.source, "g"), ""))) {
    errors.push("an angle-bracket tag must be lowercase words, such as <warmly> or <lightly amused>");
  }

  // Everything a viewer reads or hears outside {written|spoken} pairs, without markers and tags.
  const plain = narration
    .replace(/\{[^|}]*\|[^}]*\}/g, " ")
    .replace(/\[[A-Za-z0-9]+\]/g, " ")
    .replace(/<[^>]*>/g, " ");
  for (const m of plain.matchAll(/\b[A-Z]{2,}\b/g)) {
    if (!KNOWN_ACRONYMS.includes(m[0])) {
      errors.push(`"${m[0]}" is in capitals; no CAPS for emphasis (write an acronym as {${m[0]}|spoken form})`);
    }
  }
  const lower =
    parsed.captionWords
      .map((c) => c.caption)
      .join(" ")
      .toLowerCase() +
    " " +
    parsed.spoken.toLowerCase();
  for (const h of HYPE_WORDS) {
    if (new RegExp(`\\b${escape(h)}\\b`).test(lower))
      errors.push(`hype word "${h}"; let the fact carry the excitement`);
  }
  const limit = exclamationAllowance(opts.maxExclamations);
  const bangs = (parsed.spoken.match(/!/g) ?? []).length;
  if (bangs > limit) {
    const marks = bangs === 1 ? "exclamation mark" : "exclamation marks";
    errors.push(`${bangs} ${marks}; at most ${limit} per part, end statements with a period`);
  }
  return errors;
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
