/**
 * The layout of a `stack` element: a column of words and code down the board at fixed sizes, a little above the
 * middle. Pure, so the validator (does it fit?) and the compiler (which expands it into text, pill and code elements)
 * see the same picture, and no author ever sets a coordinate for words.
 */
import { CODE_HEADER, CODE_LINE_HEIGHT, CODE_PAD, type Color, type Element, type StackElement } from "./types";

/** The column: the safe area's width, from under the top margin to above the caption band. */
export const STACK_BOX = { x: 60, y: 100, w: 960, h: 1400 } as const;
export const MAX_STACK_ITEMS = 8;
export const STACK_KINDS = ["big", "title", "line", "note", "pill", "code"] as const;

type TextKind = "big" | "title" | "line" | "note";
/** Size, weight, default color and the most lines a block of each text kind may wrap to. */
export const STACK_TEXT: Record<TextKind, { size: number; bold: boolean; color: Color; maxLines: number }> = {
  big: { size: 200, bold: true, color: "emphasis", maxLines: 1 },
  title: { size: 84, bold: true, color: "ink", maxLines: 2 },
  line: { size: 58, bold: false, color: "ink", maxLines: 3 },
  note: { size: 44, bold: false, color: "muted", maxLines: 3 },
};
/** A character's share of the size, as the validator estimates a text's width; wrapping by it, a line always passes. */
export const CHAR_WIDTH = { regular: 0.5, bold: 0.56 };
/** The renderer's line pitch, and a text block's room above its first baseline and below its last. */
const PITCH = 1.3;
const ASCENT = 0.8;
const DESCENT = 0.25;
const GAP = 44;
/** Between two lines or notes in a row: they read as one paragraph. */
const TIGHT_GAP = 24;
const PILL_H = 64;
/** Share of the free height above the stack: a little above the middle reads as placed, not dropped. */
const ABOVE = 0.4;

/** Greedy word wrap to `chars` per line; a word longer than that stays on its own line. */
function greedy(words: string[], chars: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && next.length > chars) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Wraps to the column by the estimated width, then evens the lines out: the narrowest width that needs no more lines. */
function wrap(text: string, size: number, bold: boolean): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const most = Math.floor(STACK_BOX.w / ((bold ? CHAR_WIDTH.bold : CHAR_WIDTH.regular) * size));
  const lines = greedy(words, most);
  let fit = most;
  while (fit > 1 && greedy(words, fit - 1).length === lines.length) fit--;
  return greedy(words, fit);
}

export type StackLayout = {
  /** The laid-out elements in order, each with the index of the item it came from. */
  elements: { item: number; element: Element }[];
  /** Lines each item wrapped to (code: its lines; pill: 1). */
  lines: number[];
  height: number;
};

export function layoutStack(el: StackElement): StackLayout {
  const timing = (at: string | undefined) => ({
    at: at ?? el.at,
    ...(el.until !== undefined ? { until: el.until } : {}),
  });
  type Block = { height: number; place: (top: number) => Element[]; lines: number; text: boolean };
  const blocks: Block[] = el.items.map((it) => {
    if (it.kind === "code") {
      const header = it.file !== undefined ? CODE_HEADER : 0;
      return {
        height: header + it.lines.length * CODE_LINE_HEIGHT + 2 * CODE_PAD,
        lines: it.lines.length,
        text: false,
        place: (top) => {
          const { kind: _, at, ...code } = it;
          const x = STACK_BOX.x + CODE_PAD;
          return [
            { type: "code", ...timing(at), ...code, x, y: top + header + CODE_PAD, w: STACK_BOX.x + STACK_BOX.w - x },
          ];
        },
      };
    }
    if (it.kind === "pill") {
      const color = it.color ?? "ink";
      return {
        height: PILL_H,
        lines: 1,
        text: false,
        place: (top) => [{ type: "pill", ...timing(it.at), x: STACK_BOX.x, y: top, text: it.text, color }],
      };
    }
    const style = STACK_TEXT[it.kind];
    const lines = wrap(it.text, style.size, style.bold);
    const color = it.color ?? style.color;
    return {
      height: (ASCENT + PITCH * (lines.length - 1) + DESCENT) * style.size,
      lines: lines.length,
      text: it.kind === "line" || it.kind === "note",
      place: (top) =>
        lines.map((text, i) => ({
          type: "text",
          ...timing(it.at),
          x: STACK_BOX.x,
          y: top + (ASCENT + PITCH * i) * style.size,
          text,
          size: style.size,
          color,
          ...(style.bold ? { weight: "bold" as const } : {}),
        })),
    };
  });
  const gaps = blocks.map((b, i) => (i === 0 ? 0 : b.text && blocks[i - 1]!.text ? TIGHT_GAP : GAP));
  const height = blocks.reduce((sum, b, i) => sum + b.height + gaps[i]!, 0);
  let top = STACK_BOX.y + Math.max(0, (STACK_BOX.h - height) * ABOVE);
  const elements: StackLayout["elements"] = [];
  blocks.forEach((b, item) => {
    top += gaps[item]!;
    for (const element of b.place(top)) elements.push({ item, element });
    top += b.height;
  });
  return { elements, lines: blocks.map((b) => b.lines), height };
}
