import type { TimedPart } from "../scene/types";
import { MONOGRAM_BOTTOM, MONOGRAM_BOX } from "./monogram";
import { activeTheme } from "./theme";
import type { DrawOp, TextMeasurer } from "./frame";

export type Word = TimedPart["captions"][number];
/** A caption phrase: 1-5 words on at most two lines, shown from `t0` until `until`. */
export type Phrase = { words: Word[]; lines: Word[][]; t0: number; t1: number; until: number };

export const MAX_WORDS = 5;
export const MAX_CHARS = 28;
export const MAX_LINES = 2;
/** A phrase stays at least this long, unless the next one starts sooner. */
export const MIN_SHOW = 0.6;
/** A silence longer than this between two words ends the phrase. */
const GAP_BREAK = 0.35;
/** A shorter gap before the next phrase is bridged so captions do not blink. */
const BRIDGE = 0.3;
export const CAPTION_SIZE = 54;
export const CAPTION_LEAD = 66;
/** Captions share the bottom band with the monogram: from the left safe edge to just before the monogram's halo. */
export const CAPTION_BOX = { x0: 60, x1: MONOGRAM_BOX.x0 - 8, baseline: MONOGRAM_BOTTOM } as const;
const fontOf = (size: number) => `italic ${size}px ${activeTheme().serif}`;

const sentenceEnd = (w: Word) => /[.!?…:;]["'”’)]*$/.test(w.text);
const comma = (w: Word) => /[,–—]["'”’)]*$/.test(w.text);

/** Greedy wrap of words into lines of at most MAX_CHARS characters. */
function wrapWords(words: Word[]): Word[][] {
  const lines: Word[][] = [];
  let cur: Word[] = [];
  let len = 0;
  for (const w of words) {
    const add = cur.length ? len + 1 + w.text.length : w.text.length;
    if (cur.length && add > MAX_CHARS) {
      lines.push(cur);
      cur = [w];
      len = w.text.length;
    } else {
      cur.push(w);
      len = add;
    }
  }
  if (cur.length) lines.push(cur);
  return lines.length === 2 ? balance([...lines[0]!, ...lines[1]!]) : lines;
}

/** Two lines split where the longer one is shortest, so a phrase does not end in a one-word orphan. */
function balance(words: Word[]): Word[][] {
  const len = (ws: Word[]) => ws.map((w) => w.text).join(" ").length;
  let best = 1;
  for (let i = 1; i < words.length; i++) {
    const worst = Math.max(len(words.slice(0, i)), len(words.slice(i)));
    if (worst <= MAX_CHARS && worst < Math.max(len(words.slice(0, best)), len(words.slice(best)))) best = i;
  }
  return [words.slice(0, best), words.slice(best)];
}

/** A token that is only punctuation (TTS timings sometimes split "sudo ?") joins the word before it. */
function attachPunctuation(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    if (prev && !/[\p{L}\p{N}]/u.test(w.text))
      out[out.length - 1] = { ...prev, text: prev.text + w.text, t1: Math.max(prev.t1, w.t1) };
    else out.push(w);
  }
  return out;
}

/**
 * Groups word timings into short phrases. A phrase never spans a narration pause, a sentence end or a long
 * silence; it breaks at a comma once it has two words, and holds at most MAX_WORDS words on MAX_LINES lines.
 */
export function phrasesOf(spoken: Word[], pauses: number[] = []): Phrase[] {
  const words = attachPunctuation(spoken);
  const groups: Word[][] = [];
  let cur: Word[] = [];
  const pauseBetween = (a: Word, b: Word) => pauses.some((p) => p > a.t0 && p <= b.t0);
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (cur.length && prev) {
      const hard = sentenceEnd(prev) || pauseBetween(prev, w) || w.t0 - prev.t1 > GAP_BREAK;
      const soft = comma(prev) && cur.length >= 2;
      const full = cur.length >= MAX_WORDS || wrapWords([...cur, w]).length > MAX_LINES;
      if (hard || soft || full) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  });
  if (cur.length) groups.push(cur);
  return groups.map((g, i) => {
    const t0 = g[0]!.t0;
    const t1 = g[g.length - 1]!.t1;
    const next = groups[i + 1]?.[0]?.t0 ?? Infinity;
    let until = Math.min(Math.max(t1, t0 + MIN_SHOW), next);
    if (next - until < BRIDGE && !pauses.some((p) => p > t0 && p <= next)) until = next;
    return { words: g, lines: wrapWords(g), t0, t1, until };
  });
}

const cache = new WeakMap<TimedPart, Phrase[]>();
/** The part's phrases, computed once per part object. */
export function phrasesOfPart(part: TimedPart): Phrase[] {
  let p = cache.get(part);
  if (!p) cache.set(part, (p = phrasesOf(part.captions, part.pauses)));
  return p;
}

/** The phrase on screen at `t`, and the index of the word being spoken in it (-1 when none). */
export function captionAt(part: TimedPart, t: number): { phrase: Phrase; active: number } | null {
  const phrase = phrasesOfPart(part).find((p) => t >= p.t0 && t < p.until);
  if (!phrase) return null;
  let active = -1;
  if (t < phrase.t1)
    phrase.words.forEach((w, i) => {
      if (w.t0 <= t) active = i;
    });
  return { phrase, active };
}

/**
 * Caption ops: the phrase centred in CAPTION_BOX with its last baseline on the monogram's bottom, the spoken word in
 * yellow chalk, the rest in ink. A line too wide for the box is set smaller.
 */
export function captionOps(part: TimedPart, t: number, measure: TextMeasurer): DrawOp[] {
  const c = captionAt(part, t);
  if (!c) return [];
  const ops: DrawOp[] = [];
  const box = CAPTION_BOX.x1 - CAPTION_BOX.x0;
  const lines = c.phrase.lines;
  let k = 0;
  lines.forEach((line, li) => {
    const full = measure(line.map((w) => w.text).join(" "), fontOf(CAPTION_SIZE), 0);
    const size = full > box ? Math.floor((CAPTION_SIZE * box) / full) : CAPTION_SIZE;
    const font = fontOf(size);
    // One measured run: each word sits at the measured width of the text before it, so spacing is the font's own.
    const text = line.map((w) => w.text).join(" ");
    const x0 = (CAPTION_BOX.x0 + CAPTION_BOX.x1) / 2 - measure(text, font, 0) / 2;
    const y = CAPTION_BOX.baseline - (lines.length - 1 - li) * CAPTION_LEAD;
    let before = "";
    line.forEach((w) => {
      ops.push({
        type: "text",
        x: x0 + measure(before, font, 0),
        y,
        text: w.text,
        font,
        align: "left",
        color: k === c.active ? activeTheme().emphasis : activeTheme().ink,
        opacity: 1,
      });
      before += `${w.text} `;
      k++;
    });
  });
  return ops;
}
