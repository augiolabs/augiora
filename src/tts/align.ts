/** Word alignment: maps speech-recognition words onto the exact script text, plus three Whisper `Aligner`s. Web APIs only, so it runs in Node and in Workers. */
import type { Aligner, AsrWord, TtsWord } from "./types";
import { TtsTimingError } from "./types";

/** The form two words are compared in: NFC-folded, lower-cased, and stripped of everything that is not a Unicode letter or number. */
export function normalizeToken(w: string): string {
  return w
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Base64 without blowing the argument limit of String.fromCharCode on large recordings (same approach as worker/stt.ts). */
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

type ScriptToken = { word: string; charStart: number; charEnd: number; norm: string };

/**
 * Maps recognised words onto the exact script text and returns one `TtsWord` per script token (whitespace-run), in order,
 * with `charStart`/`charEnd` indexing into `text`. Matched tokens keep the ASR times; the rest are spread into the gaps
 * so the result is always monotonic and gapless. Throws `TtsTimingError` when too few script words were recognised.
 */
export function alignWords(text: string, asr: AsrWord[], opts?: { minMatch?: number }): TtsWord[] {
  const minMatch = opts?.minMatch ?? 0.8;

  const script: ScriptToken[] = [];
  for (const m of text.matchAll(/\S+/g)) {
    script.push({ word: m[0], charStart: m.index, charEnd: m.index + m[0].length, norm: normalizeToken(m[0]) });
  }

  // ASR words that carry no letters or numbers (a lone "..." and the like) cannot anchor anything.
  const asrNorm: string[] = [];
  for (let j = 0; j < asr.length; j++) asrNorm.push(normalizeToken(asr[j]!.word));
  const kept: number[] = [];
  for (let j = 0; j < asrNorm.length; j++) if (asrNorm[j] !== "") kept.push(j);
  if (kept.length === 0) throw new TtsTimingError("speech recognition returned no usable words");

  // Script tokens with no letters or numbers (a lone "-" or "—") never match and do not count against the match ratio.
  const anchor: number[] = [];
  for (let t = 0; t < script.length; t++) if (script[t]!.norm !== "") anchor.push(t);

  // Longest common subsequence over the normalized strings; the matched pairs are the script/ASR pairs inside it.
  const N = anchor.length;
  const M = kept.length;
  const row = M + 1;
  const dp = new Int32Array((N + 1) * row);
  for (let i = 1; i <= N; i++) {
    const a = script[anchor[i - 1]!]!.norm;
    const prevOff = (i - 1) * row;
    const curOff = i * row;
    for (let j = 1; j <= M; j++) {
      const diag = dp[prevOff + (j - 1)]! + (a === asrNorm[kept[j - 1]!] ? 1 : 0);
      dp[curOff + j] = Math.max(diag, dp[prevOff + j]!, dp[curOff + (j - 1)]!);
    }
  }

  // Backtrack deterministically: on ties leave the later script token unmatched, so earlier script tokens get the matches.
  const anchorAsr = new Int32Array(N).fill(-1);
  const asrMatched = new Uint8Array(M);
  let i = N;
  let j = M;
  while (i > 0 && j > 0) {
    const here = dp[i * row + j]!;
    if (here === dp[(i - 1) * row + j]!) i--;
    else if (here === dp[i * row + (j - 1)]!) j--;
    else {
      anchorAsr[i - 1] = j - 1;
      asrMatched[j - 1] = 1;
      i--;
      j--;
    }
  }

  let matched = 0;
  for (let k = 0; k < N; k++) if (anchorAsr[k]! >= 0) matched++;
  if (N > 0 && matched / N < minMatch) {
    throw new TtsTimingError(`only ${Math.round((100 * matched) / N)}% of the script words were recognised`);
  }

  const start = new Float64Array(script.length);
  const end = new Float64Array(script.length);
  const asrIndexOf = new Int32Array(script.length).fill(-1);
  for (let k = 0; k < N; k++) {
    const jk = anchorAsr[k]!;
    if (jk < 0) continue;
    const t = anchor[k]!;
    asrIndexOf[t] = jk;
    const a = asr[kept[jk]!]!;
    start[t] = a.start;
    end[t] = a.end;
  }

  // Every maximal run of unmatched script tokens gets one window; its tokens are then spread over it in proportion to their length.
  let t = 0;
  while (t < script.length) {
    if (asrIndexOf[t]! >= 0) {
      t++;
      continue;
    }
    let b = t;
    while (b < script.length && asrIndexOf[b]! < 0) b++;

    let p = -1;
    let left = 0;
    for (let u = t - 1; u >= 0; u--) {
      const jk = asrIndexOf[u]!;
      if (jk >= 0) {
        p = jk;
        left = asr[kept[jk]!]!.end;
        break;
      }
    }
    let q = M;
    let right: number | undefined;
    for (let v = b; v < script.length; v++) {
      const jk = asrIndexOf[v]!;
      if (jk >= 0) {
        q = jk;
        right = asr[kept[jk]!]!.start;
        break;
      }
    }

    // Unmatched ASR words between the anchors (the script said "RAG-ben", Whisper heard "rákban"): the run takes exactly their span.
    let L: number | undefined;
    let R: number | undefined;
    for (let k = p + 1; k < q; k++) {
      if (asrMatched[k]! === 0) {
        const a = asr[kept[k]!]!;
        if (L === undefined) L = a.start;
        R = a.end;
      }
    }
    if (L === undefined || R === undefined) {
      L = left;
      R = right ?? left + 0.3 * (b - t); // trailing run: 0.3 s per token past the last matched word
    }

    const weights: number[] = [];
    let total = 0;
    for (let u = t; u < b; u++) {
      const norm = script[u]!.norm;
      const w = norm === "" ? 1 : Math.max(1, [...norm].length);
      weights.push(w);
      total += w;
    }
    let cum = 0;
    for (let u = t; u < b; u++) {
      const w = weights[u - t]!;
      start[u] = u === t ? L : L + ((R - L) * cum) / total;
      end[u] = u === b - 1 ? R : L + ((R - L) * (cum + w)) / total;
      cum += w;
    }
    t = b;
  }

  // Repair pass, in order: starts never go backwards, words never overlap, and no word is shorter than 0.02 s.
  let prevEnd = 0;
  for (let u = 0; u < script.length; u++) {
    const s = Math.max(start[u]!, prevEnd);
    const e = Math.max(end[u]!, s + 0.02);
    start[u] = s;
    end[u] = e;
    prevEnd = e;
  }

  return script.map((tok, u) => ({
    word: tok.word,
    start: start[u]!,
    end: end[u]!,
    charStart: tok.charStart,
    charEnd: tok.charEnd,
  }));
}

/** The Workers AI whisper output object itself (not the REST envelope): reads `segments[].words[]` and ignores malformed entries. */
export function wordsFromWhisper(result: unknown): AsrWord[] {
  const out: AsrWord[] = [];
  const r = result as { segments?: unknown } | null | undefined;
  if (r && typeof r === "object" && Array.isArray(r.segments)) {
    for (const seg of r.segments) {
      if (!seg || typeof seg !== "object") continue;
      const words = (seg as { words?: unknown }).words;
      if (!Array.isArray(words)) continue;
      for (const w of words) {
        if (!w || typeof w !== "object") continue;
        const { word, start, end } = w as { word?: unknown; start?: unknown; end?: unknown };
        if (typeof word !== "string") continue;
        if (typeof start !== "number" || !Number.isFinite(start)) continue;
        if (typeof end !== "number" || !Number.isFinite(end)) continue;
        out.push({ word: word.trim(), start, end });
      }
    }
  }
  if (out.length === 0) throw new TtsTimingError("Whisper returned no word timings");
  return out;
}

/** Minimal structural type of the Workers AI binding; `Ai` from the Worker types is assignable to this. */
export type AiBinding = { run(model: string, input: Record<string, unknown>): Promise<unknown> };

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/**
 * Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo` through the AI binding. Exactly the probe parameters that
 * matched 97% of the Hungarian fixture's words: base64 audio, task, and language, nothing else.
 */
export class WorkersAiAligner implements Aligner {
  readonly identity = "whisper-large-v3-turbo@workers-ai";

  constructor(private readonly ai: AiBinding) {}

  async transcribeWords(audio: Uint8Array, _mime: string, language: string): Promise<AsrWord[]> {
    const out = await this.ai.run(WHISPER_MODEL, { audio: toBase64(audio), task: "transcribe", language });
    return wordsFromWhisper(out);
  }
}

export type RestAlignerOptions = {
  accountId: string;
  token: string;
  fetch?: typeof fetch;
};

/**
 * The same Workers AI whisper over the REST API. For build scripts only; never used in the Worker. On failure the token
 * never appears in the error message: it is replaced by "[token]".
 */
export class RestAligner implements Aligner {
  readonly identity = "whisper-large-v3-turbo@workers-ai";

  private readonly accountId: string;
  private readonly token: string;
  private readonly doFetch: typeof fetch;

  constructor({ accountId, token, fetch: f }: RestAlignerOptions) {
    this.accountId = accountId;
    this.token = token;
    this.doFetch = f ?? ((...a) => fetch(...a));
  }

  async transcribeWords(audio: Uint8Array, _mime: string, language: string): Promise<AsrWord[]> {
    const res = await this.doFetch(
      `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${WHISPER_MODEL}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify({ audio: toBase64(audio), task: "transcribe", language }),
      },
    );
    const body = await res.text().catch(() => "");
    const fail = () =>
      new Error(
        `Workers AI request failed: HTTP ${res.status}: ${body.replaceAll(this.token, "[token]").slice(0, 300)}`,
      );
    if (!res.ok) throw fail();
    let j: unknown;
    try {
      j = JSON.parse(body);
    } catch {
      throw fail();
    }
    if (!j || typeof j !== "object" || (j as { success?: unknown }).success !== true) throw fail();
    return wordsFromWhisper((j as { result?: unknown }).result);
  }
}

/**
 * A local whisper server (scripts/local-whisper.py and friends): the raw recording goes as the body with its own content
 * type, the language rides on the query string, and the answer is `{ words: [{ word, start, end }] }`.
 */
export class LocalWhisperAligner implements Aligner {
  readonly identity = "local-whisper";

  private readonly doFetch: typeof fetch;

  constructor(
    private readonly url: string,
    doFetch?: typeof fetch,
  ) {
    this.doFetch = doFetch ?? ((...a) => fetch(...a));
  }

  async transcribeWords(audio: Uint8Array, mime: string, language: string): Promise<AsrWord[]> {
    const u = new URL(this.url);
    u.searchParams.set("language", language);
    // A Uint8Array is a valid body in Node and Workers alike; the cast only satisfies @types/node's ArrayBuffer-typed BodyInit.
    const res = await this.doFetch(u.href, {
      method: "POST",
      headers: { "content-type": mime },
      body: audio as Uint8Array<ArrayBuffer>,
    });
    if (!res.ok) throw new Error(`local whisper answered ${res.status}`);
    const out = (await res.json().catch(() => null)) as { words?: unknown } | null;
    return wordsFromWhisper({ segments: [{ words: out?.words }] });
  }
}
