import type { TimedPart } from "../scene/types";

/** One flash: at `t` seconds, piece `piece` lights up with strength `amp` (0-1). */
export type Onset = { t: number; piece: number; amp: number };

/** Onsets closer than this to the previous one are skipped, in seconds. */
export const MIN_GAP = 0.11;
/** Envelope of one flash: linear attack, then exponential decay, in seconds. */
export const ATTACK = 0.04;
export const DECAY = 0.16;
/** A flash older than this is treated as dark. */
const HORIZON = 1.2;
/** After a caption ends, glow may linger this long before the monogram rests. */
export const TAIL = 0.25;

const VOWELS = /[aeiouyáéíóöőúüűàèìòùâêîôûäëïÿæøå]+/giu;

/** Rough syllable count: vowel groups, at least 1; 0 for punctuation alone. */
export function syllables(text: string): number {
  if (!/[\p{L}\p{N}]/u.test(text)) return 0;
  return Math.max(1, text.match(VOWELS)?.length ?? 0);
}

/** Mulberry32: small seeded PRNG so a part always flashes the same pieces. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Syllable-like onset times: each caption's [t0, t1] split evenly by its estimated syllables, thinned to MIN_GAP. */
export function onsetTimes(captions: TimedPart["captions"]): number[] {
  const out: number[] = [];
  for (const c of captions) {
    const n = syllables(c.text);
    for (let i = 0; i < n; i++) {
      const t = c.t0 + ((c.t1 - c.t0) * i) / n;
      const last = out[out.length - 1];
      if (last === undefined || t - last >= MIN_GAP - 1e-9) out.push(t);
    }
  }
  return out;
}

/** Assigns each onset a random piece that is not one of the last two lit, and a strength around 0.75. */
export function assignPieces(times: number[], pieces: number, seed: number): Onset[] {
  const rand = rng(seed);
  const hist: number[] = [];
  return times.map((t) => {
    const free = Array.from({ length: pieces }, (_, k) => k).filter((k) => !hist.slice(-2).includes(k));
    const piece = free[Math.floor(rand() * free.length)]!;
    hist.push(piece);
    return { t, piece, amp: 0.65 + rand() * 0.2 };
  });
}

const cache = new WeakMap<TimedPart, Map<number, Onset[]>>();

/** The part's flashes over `pieces` pieces, computed once per part object. */
export function onsetsOf(part: TimedPart, pieces: number): Onset[] {
  let byCount = cache.get(part);
  if (!byCount) cache.set(part, (byCount = new Map()));
  let o = byCount.get(pieces);
  if (!o) {
    o = assignPieces(onsetTimes(part.captions), pieces, part.n * 7919 + part.captions.length);
    byCount.set(pieces, o);
  }
  return o;
}

/** Brightness of a flash `dt` seconds after its onset (0-1). */
export function envelope(dt: number): number {
  if (dt < 0) return 0;
  if (dt < ATTACK) return dt / ATTACK;
  return Math.exp(-(dt - ATTACK) / DECAY);
}

/** True while narration is speaking at `t`: inside a caption or within TAIL after one. */
export function speakingAt(part: TimedPart, t: number): boolean {
  return part.captions.some((c) => t >= c.t0 && t < c.t1 + TAIL);
}

/** Per-piece glow (0-1) at time `t`. `level` > 0 (live loudness) sets the strength; otherwise each flash's own. */
export function glowAt(part: TimedPart, t: number, level: number, pieces: number): number[] {
  const lv = new Array<number>(pieces).fill(0);
  if (!speakingAt(part, t)) return lv;
  const live = level > 0 ? Math.min(1, 0.45 + 0.55 * level) : 0;
  for (const o of onsetsOf(part, pieces)) {
    if (o.t > t) break;
    if (t - o.t > HORIZON) continue;
    lv[o.piece] = Math.max(lv[o.piece]!, (live || o.amp) * envelope(t - o.t));
  }
  return lv;
}
