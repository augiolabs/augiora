export type CaptionWord = { caption: string; spokenStart: number; spokenEnd: number };

export type AudioTag = { tag: string; spokenStart: number; spokenEnd: number };

export type ParsedNarration = {
  /** Text sent to the voice: markers removed, `{caption|spoken}` reduced to the spoken side, `<tag>` compiled to `[tag]`. */
  spoken: string;
  captionWords: CaptionWord[];
  /** Marker name to character offset in `spoken` of the word that follows it. */
  markers: Record<string, number>;
  /** Offsets in `spoken` of the word following each `[pause...]` marker. */
  pauses: number[];
  /** ElevenLabs audio tags and their `[tag]` span in `spoken`; never captioned, never a marker target. */
  tags: AudioTag[];
};

/** Marker names in the narration: only `[name]` with letters and digits. */
export function narrationMarkers(narration: string): string[] {
  return [...narration.matchAll(/\[([A-Za-z0-9]+)\]/g)].map((m) => m[1] as string);
}

/** An authored audio tag such as `<warmly>` or `<lightly amused>`: lowercase words, spaces, commas, hyphens. */
export const TAG_PATTERN = /<([a-z][a-z ,'-]*[a-z])>/;

/** Audio tags in the narration, as written between the angle brackets. */
export function narrationTags(narration: string): string[] {
  return [...narration.matchAll(new RegExp(TAG_PATTERN.source, "g"))].map((m) => m[1] as string);
}

const TOKEN = new RegExp(
  `\\[([A-Za-z0-9]+)\\]|\\{([^|}]*)\\|([^}]*)\\}|${TAG_PATTERN.source}|(\\s+)|([^\\s[{<]+|[[{<])`,
  "g",
);

export function parseNarration(s: string): ParsedNarration {
  let spoken = "";
  const captionWords: CaptionWord[] = [];
  const markers: Record<string, number> = Object.create(null);
  const pauses: number[] = [];
  const tags: AudioTag[] = [];
  let pending: string[] = [];

  const word = (caption: string, speech: string) => {
    if (speech.trim() === "") return;
    const spokenStart = spoken.length;
    spoken += speech.trim().replace(/\s+/g, " ");
    captionWords.push({ caption: caption.trim(), spokenStart, spokenEnd: spoken.length });
    for (const name of pending) {
      if (!(name in markers)) markers[name] = spokenStart;
      if (name.startsWith("pause")) pauses.push(spokenStart);
    }
    pending = [];
  };

  for (const m of s.matchAll(TOKEN)) {
    if (m[1] !== undefined) pending.push(m[1]);
    else if (m[2] !== undefined) word(m[2], m[3] ?? "");
    else if (m[4] !== undefined) {
      // A tag is its own word in the spoken text; pending markers wait for the next real word.
      if (spoken !== "" && !spoken.endsWith(" ")) spoken += " ";
      const tag = m[4].replace(/\s+/g, " ");
      tags.push({ tag, spokenStart: spoken.length, spokenEnd: spoken.length + tag.length + 2 });
      spoken += `[${tag}] `;
    } else if (m[5] !== undefined) {
      if (spoken !== "" && !spoken.endsWith(" ")) spoken += " ";
    } else word(m[6] as string, m[6] as string);
  }
  spoken = spoken.trimEnd();
  for (const name of pending) {
    markers[name] ??= spoken.length;
    if (name.startsWith("pause")) pauses.push(spoken.length);
  }
  return { spoken, captionWords, markers, pauses, tags };
}
