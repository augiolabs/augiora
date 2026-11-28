import "@fontsource/stix-two-text/400.css";
import "@fontsource/stix-two-text/400-italic.css";
import "@fontsource/stix-two-text/500.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";

/** The featured card names the augio's live title and part count; the static text stays when the API is unreachable. */
async function fillFeatured(): Promise<void> {
  const link = document.getElementById("featured-link") as HTMLAnchorElement | null;
  if (!link) return;
  try {
    const res = await fetch(`/api/a${new URL(link.href).pathname}`);
    if (!res.ok) return;
    const body = (await res.json()) as { config?: { title?: string; creator?: string }; parts?: unknown[] };
    const title = body.config?.title;
    const parts = body.parts?.length ?? 0;
    if (title) document.getElementById("featured-title")!.textContent = title;
    if (parts > 0 && body.config?.creator) document.getElementById("featured-meta")!.textContent = `${parts} parts by ${body.config.creator}. Ask it anything about how Augiora is built.`;
  } catch {
    // Keep the static text.
  }
}

void fillFeatured();
