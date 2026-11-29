import { setTheme } from "../render/theme";
import { validateTheme } from "../theme/validate";

/**
 * Faces of the font menu the page does not bundle up front. The default board's two (STIX Two Text, IBM Plex Mono)
 * are imported by main.ts; the others load only when a creator's theme names them, so other augios never pay for them.
 */
const FACES: Record<string, () => Promise<unknown>> = {
  "Source Serif 4": () =>
    Promise.all([
      import("@fontsource/source-serif-4/400.css"),
      import("@fontsource/source-serif-4/400-italic.css"),
      import("@fontsource/source-serif-4/500.css"),
    ]),
  Literata: () =>
    Promise.all([
      import("@fontsource/literata/400.css"),
      import("@fontsource/literata/400-italic.css"),
      import("@fontsource/literata/500.css"),
    ]),
  "JetBrains Mono": () => import("@fontsource/jetbrains-mono/400.css"),
  "Source Code Pro": () => import("@fontsource/source-code-pro/400.css"),
};

/** Relative luminance of a #RRGGBB colour, 0 (black) to 1 (white). */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/**
 * Paints the page in an augio's theme: the canvas (through `setTheme`), the page around it (CSS variables), the
 * native controls (color-scheme), and the font faces the theme names. A missing or unreadable theme keeps the
 * default board. The theme was validated at publish; it is checked again because the page must never paint from
 * something that is not one.
 */
export async function applyTheme(raw: unknown, creator = ""): Promise<void> {
  const v = raw === undefined ? undefined : validateTheme(raw);
  const t = setTheme(v?.ok ? v.theme : undefined, creator);
  const root = document.documentElement.style;
  const vars: Record<string, string> = {
    "--bg": t.bg,
    "--ink": t.ink,
    "--muted": t.muted,
    "--rule": t.rule,
    "--highlight": t.emphasis,
    "--link": t.link,
    "--serif": t.serif,
    "--mono": t.mono,
  };
  for (const [k, value] of Object.entries(vars)) root.setProperty(k, value);
  const scheme = luminance(t.bg) > 0.5 ? "light" : "dark";
  // style.css sets color-scheme on :root, which wins over the meta tag, so the property is set too.
  document.documentElement.style.colorScheme = scheme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
  if (v?.ok) {
    const families = [v.theme.fonts.serif, v.theme.fonts.mono];
    await Promise.all(families.map((f) => FACES[f]?.() ?? Promise.resolve())).catch(() => undefined);
  }
}
