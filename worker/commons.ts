import { licenseVerdict, type PhotoMeta } from "../src/scene/photo";

const API = "https://commons.wikimedia.org/w/api.php";
/** Identifies this re-check client to Wikimedia; nothing about the creator or the augio is sent. */
const USER_AGENT = "augio-platform/1 (publish licence re-check)";
/** Commons answers up to 50 titles per request; one request per 50 photos keeps a publish inside the Workers subrequest limit. */
const BATCH = 50;

export type LicenseResult = { ok: true; license: string } | { ok: false; reason: string };
const unreachable = (): LicenseResult => ({ ok: false, reason: "Wikimedia Commons could not be reached" });

type ExtValue = { value?: string } | undefined;
type CommonsPage = { title?: string; missing?: boolean; imageinfo?: { extmetadata?: Record<string, ExtValue> }[] };
type CommonsBody = { query: { pages: CommonsPage[]; normalized?: { from: string; to: string }[] } };

/** True when the JSON body has the expected query.pages shape; anything else is treated as unreachable. */
function isCommonsBody(x: unknown): x is CommonsBody {
  if (typeof x !== "object" || x === null) return false;
  const query = (x as { query?: unknown }).query;
  return typeof query === "object" && query !== null && Array.isArray((query as { pages?: unknown }).pages);
}

/** One request for up to 50 distinct, well-formed titles; the result of each title. Fails closed. */
async function lookup(titles: string[], fetchFn: typeof fetch): Promise<Map<string, LicenseResult>> {
  const out = new Map<string, LicenseResult>();
  const q = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo",
    iiprop: "extmetadata",
    iiextmetadatafilter: "LicenseShortName|NonFree",
    titles: titles.join("|"),
  });
  let body: unknown;
  try {
    const res = await fetchFn(`${API}?${q}`, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(String(res.status));
    body = await res.json();
  } catch {
    for (const t of titles) out.set(t, unreachable());
    return out;
  }
  if (!isCommonsBody(body)) {
    for (const t of titles) out.set(t, unreachable());
    return out;
  }
  // Commons normalises titles (underscores become spaces); match each asked title to its page through that mapping.
  const renamed = new Map((body.query.normalized ?? []).map((n) => [n.from, n.to]));
  const pages = new Map(body.query.pages.map((p) => [p.title, p]));
  for (const t of titles) {
    // With a single title the one page returned is its answer, whatever form the title came back in.
    const page =
      pages.get(renamed.get(t) ?? t) ??
      (titles.length === 1 && body.query.pages.length === 1 ? body.query.pages[0] : undefined);
    const ii = page?.imageinfo?.[0];
    if (!page || page.missing || !ii) {
      out.set(t, { ok: false, reason: "the file was not found on Wikimedia Commons" });
      continue;
    }
    const shortName = ii.extmetadata?.LicenseShortName?.value;
    const verdict = licenseVerdict(shortName, /^true$/i.test(ii.extmetadata?.NonFree?.value ?? ""));
    out.set(t, verdict.ok ? { ok: true, license: (shortName ?? "").replace(/\s+/g, " ").trim() } : verdict);
  }
  return out;
}

/**
 * Re-checks photo licences against Wikimedia Commons at publish time instead of trusting the creator's uploaded JSON, with
 * one request per 50 photos. The answer for each photo, in order, carries Commons' own licence name so the caller can compare
 * it with what the credit shows. Fails closed: a bad title, an unreachable API, a bad response or a missing file is a refusal.
 */
export async function checkPhotoLicenses(
  metas: Pick<PhotoMeta, "title" | "name">[],
  fetchFn: typeof fetch,
): Promise<LicenseResult[]> {
  const results: (LicenseResult | undefined)[] = metas.map((m) =>
    // The title comes from the creator's uploaded JSON, so it may be missing, not a string, or contain the batch separator.
    typeof m.title !== "string" || !m.title.startsWith("File:") || m.title.includes("|")
      ? { ok: false, reason: `${JSON.stringify(m.title)} is not a Wikimedia Commons file title` }
      : undefined,
  );
  const wanted = [...new Set(metas.filter((_, i) => results[i] === undefined).map((m) => m.title))];
  const answers = new Map<string, LicenseResult>();
  for (let i = 0; i < wanted.length; i += BATCH)
    for (const [t, r] of await lookup(wanted.slice(i, i + BATCH), fetchFn)) answers.set(t, r);
  return metas.map((m, i) => results[i] ?? answers.get(m.title) ?? unreachable());
}

/** One photo: `checkPhotoLicenses` for a single title. */
export async function checkPhotoLicense(
  meta: Pick<PhotoMeta, "title" | "name">,
  fetchFn: typeof fetch,
): Promise<LicenseResult> {
  return (await checkPhotoLicenses([meta], fetchFn))[0]!;
}
