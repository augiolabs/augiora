import type { TimedPart } from "../scene/types";

/** The feed is append-only: only parts numbered above the current last one are taken, earlier objects stay as they are. */
export function mergeFeed(current: TimedPart[], incoming: TimedPart[]): TimedPart[] {
  const last = current.reduce((m, p) => Math.max(m, p.n), 0);
  const fresh = incoming.filter((p) => p.n > last).sort((a, b) => a.n - b.n);
  return fresh.length === 0 ? current : [...current, ...fresh];
}

const RECORDER_TYPES = ["audio/mp4", "audio/webm;codecs=opus"];

export function pickRecorderType(isSupported: (t: string) => boolean): string | null {
  return RECORDER_TYPES.find((t) => isSupported(t)) ?? null;
}

export async function fetchFeed(
  url: string,
  fetchFn: typeof fetch = fetch,
  headers?: Record<string, string>,
): Promise<TimedPart[]> {
  const res = await fetchFn(url, { cache: "no-store", headers });
  if (!res.ok) throw new Error(`feed ${res.status}`);
  const body = (await res.json()) as { parts?: TimedPart[] };
  return body.parts ?? [];
}

/** The href for a source link, or null unless it is an absolute http(s) URL. */
export function safeHttpUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
