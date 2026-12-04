import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseNarration } from "../src/scene/narration";
import { clipLegibility, clipWarnings, validatePart } from "../src/scene/validate";
import { MIN_PHONE_TEXT_PX, type ClipLibrary } from "../src/scene/clip";
import { loadClips } from "./clip";
import { loadPhotos } from "./photo";
import type { PhotoLibrary } from "../src/scene/photo";
import { FAKE_CHARS_PER_SEC, FakeTts, speakingRate } from "../src/tts/fake";
import type { AuthoredPart } from "../src/scene/types";
import { parseAugioConfig } from "../worker/publish-compile";

/** Narration length a main-thread part must have, in seconds at the augio's speaking rate. */
export const PART_SECONDS = { min: 30, max: 60 } as const;
export const DEFAULT_SLUG = "stand-in";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The folder that holds the augios: `$AUGIO_CONTENT_DIR` when set (creators keep their augios outside this repo),
 * else `<root>/content`, which only holds the stand-in fixture.
 */
export function contentBase(root: string): string {
  const env = process.env.AUGIO_CONTENT_DIR;
  return env ? resolve(root, env) : join(root, "content");
}

/** `<content base>/<slug>` paths; throws on a slug that is not kebab-case. */
export function contentPaths(root: string, slug: string, base: string = contentBase(root)) {
  if (!SLUG.test(slug)) throw new Error(`slug ${JSON.stringify(slug)} must be kebab-case, such as my-post`);
  const dir = join(base, slug);
  return {
    dir,
    source: join(dir, "source.md"),
    thread: join(dir, "thread.json"),
    clips: join(dir, "clips"),
    photos: join(dir, "photos"),
  };
}

/**
 * Files of content/<slug>/ a main thread may draw facts from, in this order: the post itself, the owner's brief
 * (hook and framing lines) and the owner-approved "what changed since the post" note. Every other file in the
 * folder (drafts such as habits.md) is background only. A missing file is skipped.
 */
export const GROUNDING_FILES = ["source.md", "brief.md", "changed-since.md"] as const;

/** A text the thread may draw on, named by its file. */
export type GroundingSource = { file: string; text: string };

/** The GROUNDING_FILES that exist in content/<slug>/, with their text. */
export function groundingSources(root: string, slug: string): GroundingSource[] {
  const { dir } = contentPaths(root, slug);
  return GROUNDING_FILES.filter((f) => existsSync(join(dir, f))).map((file) => ({
    file,
    text: readFileSync(join(dir, file), "utf8"),
  }));
}

/** A bare string is the post alone (source.md). */
const asSources = (s: string | GroundingSource[]): GroundingSource[] =>
  typeof s === "string" ? [{ file: "source.md", text: s }] : s;

/** Slugs under the content base that hold both source.md and thread.json. */
export function threadSlugs(root: string, base: string = contentBase(root)): string[] {
  return readdirSync(base, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() && existsSync(join(base, d.name, "source.md")) && existsSync(join(base, d.name, "thread.json")),
    )
    .map((d) => d.name)
    .sort();
}

/** 15.5 stays "15.5" and 10 stays "10", so a printed pace matches the number in augio.json. */
export function formatRate(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/**
 * Seconds the part lasts at `charsPerSec` spoken characters per second. The fake voice times scenes with the same
 * rate, so the length window and a frame sheet describe one pace.
 */
export function estimateSeconds(narration: string, charsPerSec: number = FAKE_CHARS_PER_SEC): number {
  return parseNarration(narration).spoken.length / charsPerSec;
}

/**
 * The speaking rate of `dir`/augio.json. A missing file uses the default. A file that is present is parsed with the
 * same rules as publish, so a typo in `voice.charsPerSec` cannot fall through to 15.5 and pass the length window.
 */
export function speakingRateAt(dir: string): { charsPerSec: number; errors: string[] } {
  const file = join(dir, "augio.json");
  if (!existsSync(file)) return { charsPerSec: FAKE_CHARS_PER_SEC, errors: [] };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { charsPerSec: FAKE_CHARS_PER_SEC, errors: [`augio.json is not valid JSON: ${(e as Error).message}`] };
  }
  const parsed = parseAugioConfig(json);
  if (!parsed.ok) return { charsPerSec: FAKE_CHARS_PER_SEC, errors: parsed.errors.map((e) => `augio.json: ${e}`) };
  return { charsPerSec: speakingRate(parsed.config.voice.charsPerSec), errors: [] };
}

/** The silent voice at the augio's pace. Throws the parser's errors when augio.json is present and invalid. */
export function paceTts(dir: string): FakeTts {
  const pace = speakingRateAt(dir);
  if (pace.errors.length) throw new Error(pace.errors.join("\n"));
  return new FakeTts(pace.charsPerSec);
}

// ---- grounding ----------------------------------------------------------------------------------

/**
 * English number words and the digits a source may use instead, so a label `81` and a post that says
 * "eighty-one" are the same fact. "one" is left out on its own: it is mostly "the one thing". It stays as the
 * unit of a compound. Hundred and thousand are not multiplied ("two hundred" stays 2 and 100): joining them
 * would also read "two hundred-page books" as 200.
 */
const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"] as const;
const TEENS = [
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;

const BARE_NUMBERS: Record<string, string> = { zero: "0", hundred: "100", thousand: "1000" };
const HYPHEN_COMPOUNDS: Record<string, string> = {};
const SPACE_COMPOUNDS: Record<string, string> = {};
UNITS.forEach((word, i) => {
  if (i > 0) BARE_NUMBERS[word] = String(i + 1);
});
TEENS.forEach((word, i) => {
  BARE_NUMBERS[word] = String(10 + i);
});
TENS.forEach((word, i) => {
  const tens = (i + 2) * 10;
  BARE_NUMBERS[word] = String(tens);
  UNITS.forEach((unit, j) => {
    const digit = String(tens + j + 1);
    HYPHEN_COMPOUNDS[`${word}-${unit}`] = digit;
    SPACE_COMPOUNDS[`${word} ${unit}`] = digit;
  });
});
const NUMBER_WORDS: Record<string, string> = { ...BARE_NUMBERS, ...HYPHEN_COMPOUNDS, ...SPACE_COMPOUNDS };

const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Hyphens a post may use between tens and units: ASCII, the Unicode dash block, and the minus sign. */
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2212]/g;
const foldNumbers = (s: string) => flat(s).replace(DASHES, "-");
const byLength = (words: string[]) => [...words].sort((a, b) => b.length - a.length || a.localeCompare(b));
const alt = (words: string[]) => byLength(words).map(esc).join("|");

/**
 * Longest form first. A hyphenated or spaced tens-unit is one number ("eighty-one" is 81, not 80).
 * The spaced form does not swallow a following hyphen, so "twenty one-off" is not 21.
 * A bare word still matches before a hyphen ("five-minute" is 5).
 */
const NUMBER_WORD_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:` +
    `(?:${alt(Object.keys(HYPHEN_COMPOUNDS))})(?![\\p{L}\\p{N}])|` +
    `(?:${alt(Object.keys(SPACE_COMPOUNDS))})(?![\\p{L}\\p{N}-])|` +
    `(?:${alt(Object.keys(BARE_NUMBERS))})(?![\\p{L}\\p{N}])` +
    `)`,
  "gu",
);

/** A fresh regex: a global one's lastIndex would otherwise leak between the corpus and the thread. */
const numberWordRe = () => new RegExp(NUMBER_WORD_RE.source, "gu");

/** The text with every number word replaced by its digits. Terms and code lines keep the raw corpus. */
function spellDigits(text: string): string {
  return foldNumbers(text).replace(numberWordRe(), (word) => NUMBER_WORDS[word] ?? word);
}

function numberWordsIn(text: string): { word: string; digit: string }[] {
  return [...foldNumbers(text).matchAll(numberWordRe())].flatMap((m) => {
    const digit = NUMBER_WORDS[m[0]];
    return digit === undefined ? [] : [{ word: m[0], digit }];
  });
}

/** A visible or spoken piece of the thread that names a fact, and where it came from. */
type Item = { where: string; text: string };

/** Words a viewer reads: captions (the written side of pairs) of a narration, split into sentences. */
function captionSentences(narration: string): string[] {
  const words = parseNarration(narration).captionWords.map((c) => c.caption);
  const out: string[] = [];
  let cur: string[] = [];
  for (const w of words) {
    cur.push(w);
    // A closing quote may be a guillemet or a curly quote, as in Hungarian and Spanish narration.
    if (/[.?!:]["')»”’]?$/.test(w)) {
      out.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length) out.push(cur.join(" "));
  return out;
}

/**
 * Terms a reader would take as a fact: names, versions, commands, paths.
 * Letter classes are Unicode, so Hungarian and Spanish are checked like English: `Kovács` and `José` are names,
 * and `MÁV` is an acronym. The contraction skip stays ASCII; it only drops English forms such as I'm and That's.
 */
function terms(sentence: string): string[] {
  const out: string[] = [];
  const tokens = sentence.split(/\s+/).filter(Boolean);
  tokens.forEach((raw, i) => {
    // Wrapping quotes include «», „” and Spanish ¿¡. The trailing class also drops sentence punctuation.
    const t = raw.replace(/^[("'“‘«„‹¿¡]+|[)"'”’»›.,;:?!]+$/g, "");
    if (t.length < 2 || /^[A-Z][a-z]*'[a-z]+$/.test(t)) return; // I'm, That's
    if (NUMBER_WORDS[foldNumbers(t)] !== undefined) return; // "Forty" is a number, not a name
    const technical =
      (/[./@_~]/.test(t) ||
        /\p{Ll}\p{Lu}/u.test(t) ||
        /^[\p{Lu}\p{N}]{2,}$/u.test(t) ||
        /\p{L}-\p{L}.*\p{Lu}/u.test(t)) &&
      /\p{L}/u.test(t);
    const capital = /^\p{Lu}\p{Ll}+$/u.test(t);
    if (technical || (capital && i > 0)) out.push(t);
  });
  return out;
}

function numbers(text: string): string[] {
  return [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

const hasNumber = (corpus: string, n: string) => new RegExp(`(?<![\\d.])${esc(n)}(?![\\d]|\\.\\d)`).test(corpus);
// An accented letter is a word character, so "bor" is not found inside "boróka".
const hasTerm = (corpus: string, t: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${esc(t.toLowerCase())}(?![\\p{L}\\p{N}])`, "u").test(corpus);

function items(part: AuthoredPart, p: string): { sentences: Item[]; labels: Item[]; code: Item[] } {
  const sentences = captionSentences(part.narration).map((text) => ({ where: `${p} narration`, text }));
  const labels: Item[] = [];
  const code: Item[] = [];
  part.scenes.forEach((s, si) =>
    s.elements.forEach((e, ei) => {
      const where = `${p} scenes[${si}].elements[${ei}]`;
      if (e.type === "text" || e.type === "pill") labels.push({ where, text: e.text });
      else if (e.type === "box") {
        labels.push({ where, text: e.title });
        if (e.sub) labels.push({ where, text: e.sub });
      } else if (e.type === "arrow" && e.label) labels.push({ where, text: e.label });
      else if (e.type === "code") for (const l of e.lines) if (l.trim()) code.push({ where, text: l.trim() });
    }),
  );
  return { sentences, labels, code };
}

/**
 * Mechanical half of "every claim comes from the sources": every number, named term and code line the viewer
 * hears or reads must appear in one of the grounding sources (a bare string is source.md alone). Returns one message per miss.
 * The judgment half (does the sentence say what the source says) is the claim table in `claimTable`.
 */
export function groundingProblems(thread: AuthoredPart[], sources: string | GroundingSource[]): string[] {
  const texts = asSources(sources).map((s) => s.text);
  // Terms and code lines stay literal. Numbers read a copy where spelled numbers are digits, per source so a
  // word at the end of one file cannot join a word at the start of the next.
  const corpus = texts.map(flat).join("\n");
  const spelled = texts.map(spellDigits).join("\n");
  const errors: string[] = [];
  thread.forEach((part, i) => {
    const { sentences, labels, code } = items(part, `part ${i + 1}`);
    for (const it of [...sentences, ...labels]) {
      for (const n of numbers(it.text))
        if (!hasNumber(spelled, n)) errors.push(`${it.where}: number ${n} is not in the source ("${it.text}")`);
      for (const t of terms(it.text))
        if (!hasTerm(corpus, t)) errors.push(`${it.where}: "${t}" is not in the source ("${it.text}")`);
      // The same map, the other way. A compound is one word, and "fiveó" is not "five".
      for (const { word, digit } of numberWordsIn(it.text)) {
        if (!hasNumber(spelled, digit)) {
          errors.push(`${it.where}: "${word}" (${digit}) is not in the source ("${it.text}")`);
        }
      }
    }
    for (const c of code)
      if (!corpus.includes(flat(c.text)))
        errors.push(`${c.where}: code line ${JSON.stringify(c.text)} is not in the source`);
  });
  return errors;
}

const STOP = new Set(
  "about after again also because before being both does doing each even from have here into just like more most much only other over same should some such than that their them then there these they this those through very what when where which while will with would your you're it's that's isn't don't".split(
    " ",
  ),
);
const content = (s: string) =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.'/-]*[\p{L}\p{N}]/gu) ?? []).filter(
      (w) => w.length >= 4 && !STOP.has(w),
    ),
  );

export type ClaimRow = { part: number; sentence: string; best: string; file: string; overlap: number };

/** Each narration sentence with the source line (and its file) that shares most of its content words, for the claim review. */
export function claimTable(thread: AuthoredPart[], sources: string | GroundingSource[]): ClaimRow[] {
  const all = asSources(sources).flatMap((s) =>
    s.text
      .split(/\n+|(?<=[.?!])\s+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 3)
      .map((line) => ({ line, file: s.file })),
  );
  const lines = all.map((l) => l.line);
  const lineWords = lines.map(content);
  const rows: ClaimRow[] = [];
  thread.forEach((part, i) => {
    for (const sentence of captionSentences(part.narration)) {
      const words = content(sentence);
      let best = "";
      let file = "";
      let overlap = words.size === 0 ? 1 : 0;
      lineWords.forEach((lw, j) => {
        if (words.size === 0) return;
        const hit =
          [...words].filter((w) => lw.has(w) || [...lw].some((x) => x.startsWith(w.slice(0, 5)) && w.length >= 5))
            .length / words.size;
        if (hit > overlap) {
          overlap = hit;
          best = lines[j] as string;
          file = all[j]!.file;
        }
      });
      rows.push({ part: i + 1, sentence, best, file, overlap: Math.round(overlap * 100) / 100 });
    }
  });
  return rows;
}

// ---- whole-thread check ---------------------------------------------------------------------------

export type CheckOptions = {
  parts?: number;
  clips?: ClipLibrary;
  photos?: PhotoLibrary;
  /** Spoken characters per second. Omitted means the default 15.5. */
  charsPerSec?: number;
};
export type PartSummary = { n: number; title: string; seconds: number; chars: number; scenes: number; tags: number };
export type CheckResult = {
  errors: string[];
  warnings: string[];
  parts: PartSummary[];
  claims: ClaimRow[];
  legibility: { part: number; path: string; src: string; minPx: number; maxRectWidth: number }[];
};

/** Everything a drafted main thread must pass before the owner sees it. */
export function checkThread(raw: unknown, source: string | GroundingSource[], opts: CheckOptions = {}): CheckResult {
  const errors: string[] = [];
  if (!Array.isArray(raw))
    return { errors: ["thread.json must be an array of parts"], warnings: [], parts: [], claims: [], legibility: [] };
  const warnings: string[] = [];
  const legibility: CheckResult["legibility"] = [];
  if (opts.parts !== undefined && raw.length !== opts.parts) errors.push(`${raw.length} parts, expected ${opts.parts}`);
  const valid: AuthoredPart[] = [];
  const parts: PartSummary[] = [];
  const rate = opts.charsPerSec ?? FAKE_CHARS_PER_SEC;
  raw.forEach((p, i) => {
    const v = validatePart(p, { clips: opts.clips ?? {}, photos: opts.photos ?? {} });
    if (!v.ok) {
      errors.push(...v.errors.map((e) => `part ${i + 1} ${e}`));
      return;
    }
    if (opts.clips) {
      warnings.push(...clipWarnings(v.part, opts.clips).map((w) => `part ${i + 1} ${w}`));
      legibility.push(...clipLegibility(v.part, opts.clips).map((l) => ({ part: i + 1, ...l })));
    }
    if (v.part.followup) errors.push(`part ${i + 1}: a main-thread part has no followup`);
    const seconds = estimateSeconds(v.part.narration, rate);
    if (seconds < PART_SECONDS.min || seconds > PART_SECONDS.max) {
      errors.push(
        `part ${i + 1}: about ${seconds.toFixed(0)} s of narration at ${formatRate(rate)} characters per second, keep it within ${PART_SECONDS.min}-${PART_SECONDS.max} s`,
      );
    }
    if (v.part.scenes.length < 2)
      errors.push(`part ${i + 1}: ${v.part.scenes.length} scene; markers should drive at least 2`);
    valid.push(v.part);
    parts.push({
      n: i + 1,
      title: v.part.title,
      seconds: Math.round(seconds * 10) / 10,
      chars: parseNarration(v.part.narration).spoken.length,
      scenes: v.part.scenes.length,
      tags: parseNarration(v.part.narration).tags.length,
    });
  });
  errors.push(...groundingProblems(valid, source));
  return { errors, warnings, parts, claims: claimTable(valid, source), legibility };
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** `npm run thread:check -- --slug <slug> [--parts 3]`: prints the part table, the claim table and every problem. */
export function main(root: string, argv = process.argv.slice(2)) {
  const slug = arg(argv, "--slug") ?? DEFAULT_SLUG;
  const want = arg(argv, "--parts");
  const paths = contentPaths(root, slug);
  const lib = loadClips(paths.clips);
  const pics = loadPhotos(paths.photos);
  const sources = groundingSources(root, slug);
  const pace = speakingRateAt(paths.dir);
  const res = checkThread(JSON.parse(readFileSync(paths.thread, "utf8")), sources, {
    parts: want === undefined ? undefined : Number(want),
    clips: lib.clips,
    photos: pics.photos,
    charsPerSec: pace.charsPerSec,
  });
  res.errors.unshift(...pace.errors, ...lib.errors, ...pics.errors);
  console.log(
    `content/${slug}/thread.json, grounded in ${sources.map((s) => s.file).join(", ")} (${formatRate(pace.charsPerSec)} spoken characters per second)`,
  );
  for (const p of res.parts)
    console.log(
      `  part ${p.n}  ${p.seconds.toFixed(1).padStart(5)} s  ${String(p.chars).padStart(4)} chars  ${p.scenes} scenes  ${p.tags} tags  ${p.title}`,
    );
  console.log("\nclaims (overlap with the closest source line; read every row under 0.6):");
  for (const c of res.claims) {
    const flag = c.overlap < 0.6 ? "?" : " ";
    console.log(
      `${flag} ${c.part} ${c.overlap.toFixed(2)}  ${c.sentence}\n           <- ${c.best ? `${c.file}: ${c.best}` : "(no match)"}`,
    );
  }
  if (res.legibility.length) {
    console.log(`\nterminal text on a 390 px phone (needs >= ${MIN_PHONE_TEXT_PX} px):`);
    for (const l of res.legibility) {
      console.log(
        `  part ${l.part} ${l.path} ${l.src}: ${l.minPx} px at its widest camera; widest legible rect ${l.maxRectWidth} clip px`,
      );
    }
  }
  if (res.warnings.length) {
    console.log(`\n${res.warnings.length} warnings:`);
    for (const w of res.warnings) console.log(`  ${w}`);
  }
  if (res.errors.length) {
    console.log(`\n${res.errors.length} problems:`);
    for (const e of res.errors) console.log(`  ${e}`);
    process.exitCode = 1;
  } else
    console.log(
      `\nOK: valid, 30-60 s per part at ${formatRate(pace.charsPerSec)} characters per second, every number, term and code line is in the sources`,
    );
}
