import {
  MAX_CALLS_PER_TURN,
  MAX_FOLLOWUP_CLIPS,
  MAX_GREPS,
  MAX_MODEL_CALLS,
  MAX_SCRIPTS,
  MAX_SEARCHES,
  TOOLS,
} from "../src/agent/tools";
import { MAX_LIST, MAX_READ_LINES } from "../src/agent/tree";
import { MAX_MOMENTS } from "../src/scene/clip";
import {
  KNOWLEDGE_FILE_BYTES,
  KNOWLEDGE_LIMITS,
  KNOWLEDGE_PATH,
  REFUSED_NAMES,
  TOKEN_KINDS,
} from "../src/knowledge/validate";
import { FONT_MENU } from "../src/render/theme";
import { MAX_ELEMENTS, MAX_NARRATION } from "../src/scene/validate";
import { CONTRAST_FLOORS } from "../src/theme/validate";
import { CONTENT_TYPES, LIMITS } from "./augio";
import { MAX_CURATED_BYTES, TEXT_FILE_BYTES } from "./creator-api";
import { LANGUAGES } from "./publish-compile";
import { DEFAULT_SPEAK_DAILY_LIMIT, MAX_SPEAK_CHARS } from "./speak";

/**
 * The platform's rules as data, for the creator's local skills (augio-skills): what a version may hold and what a
 * follow-up can do, built from the constants the Worker enforces, so a skill never works from a stale copy. Only rules
 * enforced today belong here. Bump CONTRACT_VERSION whenever a value or a field changes meaning.
 */
export const CONTRACT_VERSION = 2;

/** Element types a follow-up may draw: every type the validator knows (a clip only from recordings opened to follow-ups). */
const FOLLOWUP_ELEMENTS = ["text", "box", "pill", "arrow", "code", "diagram", "stack", "clip", "photo"] as const;

export function contract() {
  return {
    contract: CONTRACT_VERSION,
    languages: LANGUAGES,
    upload: {
      fileBytes: LIMITS.fileBytes,
      versionBytes: LIMITS.versionBytes,
      files: LIMITS.files,
      textFileBytes: TEXT_FILE_BYTES,
      contentTypes: CONTENT_TYPES,
      required: ["augio.json", "thread.json"],
    },
    notes: { folder: "curated/", totalBytes: MAX_CURATED_BYTES },
    knowledge: {
      file: KNOWLEDGE_PATH,
      format: 1,
      ...KNOWLEDGE_LIMITS,
      bundleBytes: KNOWLEDGE_FILE_BYTES,
      refusedNames: REFUSED_NAMES,
      refusedTokens: TOKEN_KINDS,
      servedToBrowsers: false,
    },
    theme: { fonts: FONT_MENU, contrastFloors: CONTRAST_FLOORS },
    clips: {
      followups: ["silent"],
      perFollowup: MAX_FOLLOWUP_CLIPS,
      maxMoments: MAX_MOMENTS,
      moment: '{ from: seconds, to: seconds, what: text, file?: path, lines?: "40" or "40-52" }',
    },
    speak: { scope: "voice", maxChars: MAX_SPEAK_CHARS, dailyCallsDefault: DEFAULT_SPEAK_DAILY_LIMIT },
    followups: {
      tools: TOOLS.map((t) => t.name),
      elements: FOLLOWUP_ELEMENTS,
      maxElements: MAX_ELEMENTS,
      maxNarrationChars: MAX_NARRATION,
      maxModelCalls: MAX_MODEL_CALLS,
      maxToolCallsPerTurn: MAX_CALLS_PER_TURN,
      maxSearches: MAX_SEARCHES,
      maxScripts: MAX_SCRIPTS,
      maxGreps: MAX_GREPS,
      readLines: MAX_READ_LINES,
      listPaths: MAX_LIST,
      reads: ["notes/", "thread/", "knowledge/"],
    },
  };
}

export const handleContract = (): Response => Response.json(contract(), { headers: { "cache-control": "no-store" } });
