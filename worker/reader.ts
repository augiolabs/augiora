import type { TreeFile } from "../src/agent/tree";
import type { ReaderContext } from "../src/agent/types";
import type { FollowupClip } from "../src/scene/clip";
import type { TimedElement, TimedPart } from "../src/scene/types";
import type { Env } from "./env";

/**
 * What a follow-up knows besides the question (#1): the main thread as files, and where this reader paused and what
 * they asked before. Everything here is reader or creator text, so the agent receives it inside DATA blocks.
 */

type Caption = { text: string; t0: number; t1: number };

/** A main part as the agent reads it: its narration, what appears on screen, and the timed captions for positions. */
export type ThreadPart = { n: number; title: string; narration: string; screen: string[]; captions: Caption[] };

/** Characters of "what was being said" at the reader's pause. */
export const MAX_SAID = 400;
/** Earlier questions of the session shown to the agent, newest kept. */
export const MAX_EARLIER = 5;
/** Characters of an earlier answer's narration. */
export const MAX_EARLIER_NARRATION = 1000;

const narrationOf = (captions: Caption[]) => captions.map((c) => c.text).join(" ");

function screenLine(e: TimedElement): string | null {
  const at = `${e.t0.toFixed(1)} s · `;
  switch (e.type) {
    case "text":
      return `${at}text: ${e.text}`;
    case "box":
      return `${at}box: ${e.title}${e.sub ? ` (${e.sub})` : ""}`;
    case "pill":
      return `${at}pill: ${e.text}`;
    case "arrow":
      return e.label ? `${at}arrow: ${e.label}` : null;
    case "code":
      return `${at}code:\n${e.lines.map((l) => `      ${l}`).join("\n")}`;
    case "diagram": {
      const label = new Map(e.nodes.map((n) => [n.id, n.label]));
      const arrows = e.edges.map((x) => `${label.get(x.from)} -> ${label.get(x.to)}`).join(", ");
      return `${at}diagram: ${e.nodes.map((n) => n.label).join(", ")}${arrows ? `; ${arrows}` : ""}`;
    }
    case "photo":
      return `${at}photo: ${e.src}`;
    case "clip":
      return `${at}clip: ${e.panes.map((p) => p.src).join(", ")}`;
  }
}

export function threadOf(parts: TimedPart[]): ThreadPart[] {
  return parts.map((p) => ({
    n: p.n,
    title: p.title,
    narration: narrationOf(p.captions),
    screen: p.elements.map(screenLine).filter((l): l is string => l !== null),
    captions: p.captions,
  }));
}

/** `thread/part-N.md`: the part's title, narration and on-screen text. */
export function threadFiles(thread: ThreadPart[]): TreeFile[] {
  return thread.map((p) => ({
    path: `thread/part-${p.n}.md`,
    text: [
      `# Part ${p.n}: ${p.title}`,
      "",
      "## Narration",
      "",
      p.narration,
      "",
      "## On screen (seconds from the start of the part)",
      "",
      ...p.screen.map((l) => `- ${l}`),
      "",
    ].join("\n"),
  }));
}

/** `clips/<name>.md`: what a recording opened to follow-ups shows and when, so `grep` finds the moment to cut to. */
export function clipFiles(clips: Record<string, FollowupClip> = {}): TreeFile[] {
  return Object.entries(clips).map(([name, c]) => ({
    path: `clips/${name}.md`,
    text: [
      `# Recording ${name}`,
      "",
      `${c.kind ?? "other"}, ${c.duration.toFixed(1)} s, ${c.width}x${c.height} pixels`,
      ...(c.description ? ["", c.description] : []),
      "",
      "## Timeline (seconds into the recording)",
      "",
      ...(c.timeline ?? []).map(
        (m) => `- ${m.from}-${m.to} s: ${m.what}${m.file ? ` (${m.file}${m.lines ? `, lines ${m.lines}` : ""})` : ""}`,
      ),
      ...(c.events?.length
        ? [
            "",
            "## Marks (a camera rect may be event:<label>)",
            "",
            ...c.events.map((e) => `- ${e.label} at ${e.t.toFixed(1)} s`),
          ]
        : []),
      "",
    ].join("\n"),
  }));
}

export const noteFiles = (curated: { id: string; text: string }[]): TreeFile[] =>
  curated.map((d) => ({ path: `notes/${d.id}.md`, text: d.text }));

/** What was said up to `second`, the last MAX_SAID characters cut at a word. */
export function saidAround(captions: Caption[], second: number): string {
  const s = narrationOf(captions.filter((c) => c.t0 <= second && c.t1 >= second - 8));
  if (s.length <= MAX_SAID) return s;
  const tail = s.slice(-MAX_SAID);
  return tail.slice(tail.indexOf(" ") + 1);
}

type Row = { text: string; status: string; refusal: string | null; json: string | null };

/**
 * The reader block for one question of an augio. The part number comes from the player and is not trusted: up to
 * `mainLast` it is a main part; above, it is this session's follow-up number `part - mainLast`; anything else is
 * dropped. Earlier questions are this session's only (filtered by augio and session), oldest first.
 */
export async function readerContext(
  env: Env,
  q: { id: string; augioId: string; sessionId: string; part?: number; second?: number },
  thread: ThreadPart[],
  mainLast: number,
): Promise<ReaderContext> {
  const out: ReaderContext = {};
  const { part, second } = q;
  if (typeof part === "number" && typeof second === "number" && Number.isInteger(part) && part >= 1) {
    if (part <= mainLast) {
      const t = thread.find((p) => p.n === part);
      if (t) out.position = { part, kind: "main", title: t.title, second, said: saidAround(t.captions, second) };
    } else {
      const row = await env.DB.prepare("SELECT json FROM parts WHERE augio_id = ? AND session_id = ? AND n = ?")
        .bind(q.augioId, q.sessionId, part - mainLast)
        .first<{ json: string }>();
      if (row) {
        const p = JSON.parse(row.json) as TimedPart;
        out.position = { part, kind: "followup", title: p.title, second, said: saidAround(p.captions, second) };
      }
    }
  }
  const { results } = await env.DB.prepare(
    `SELECT q.text, q.status, q.refusal, p.json FROM questions q LEFT JOIN parts p ON p.question_id = q.id
     WHERE q.augio_id = ?1 AND q.session_id = ?2 AND q.id != ?3 AND q.rowid < (SELECT rowid FROM questions WHERE id = ?3)
     ORDER BY q.rowid DESC LIMIT ${MAX_EARLIER}`,
  )
    .bind(q.augioId, q.sessionId, q.id)
    .all<Row>();
  const earlier = results.reverse().map((r) => {
    const e: NonNullable<ReaderContext["earlier"]>[number] = { question: r.text, status: r.status };
    if (r.json) {
      const p = JSON.parse(r.json) as TimedPart;
      e.answer = { title: p.title, narration: narrationOf(p.captions).slice(0, MAX_EARLIER_NARRATION) };
    }
    if (r.refusal) e.refusal = r.refusal;
    return e;
  });
  if (earlier.length) out.earlier = earlier;
  return out;
}
