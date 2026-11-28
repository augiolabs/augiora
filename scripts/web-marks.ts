// In-page helpers for record-web: find an exact phrase as a DOM Range, scroll it into view smoothly and draw a
// hand-drawn chalk highlight or underline over it in an overlay layer (the page's own CSS is never changed).
// `installWebMarks` runs inside the page (stringified into an init script), so it must stay self-contained.

/** A box in CSS px, viewport coordinates. */
export type WebBox = { x: number; y: number; width: number; height: number };
/** What a page call addresses: an element (from a locator) or an exact phrase, `nth` visible match (default 0). */
export type PageTarget = Element | { text: string; nth?: number };
export type MarkOptions = { kind?: "highlight" | "underline"; ms?: number; color?: string; opacity?: number };
export type WebMarks = {
  /** The Range of the `nth` visible match of `text`; whitespace in `text` matches any (or no) whitespace. */
  find(text: string, nth?: number): Range | null;
  /** Merged per-line client rects of the target (CSS px, viewport). */
  lines(target: PageTarget): WebBox[];
  /**
   * Eases the page so the target's centre lands at `at` × the viewport height (default 0.42; without `at` a target
   * already well inside the viewport stays put); resolves with its box once the page has stopped moving.
   */
  scrollTo(target: PageTarget, opts?: { at?: number; ms?: number }): Promise<WebBox>;
  /** The target's box now (union of its lines). */
  box(target: PageTarget): WebBox;
  /** Draws the mark (animated, left to right, line by line) and returns the target's box and the animation length. */
  mark(target: PageTarget, opts?: MarkOptions): { box: WebBox; ms: number };
  clear(): void;
};

/** The marks library, installed as `window.__aguWeb`. Self-contained: it runs in the page. */
export function installWebMarks(): void {
  const w = window as unknown as { __aguWeb?: WebMarks };
  if (w.__aguWeb) return;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|SVG)$/i;

  const visibleRects = (r: Range) => [...r.getClientRects()].filter((b) => b.width > 1 && b.height > 1);

  function find(text: string, nth = 0): Range | null {
    const nodes: Text[] = [];
    const starts: number[] = [];
    let all = "";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.parentElement && !SKIP.test(n.parentElement.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      starts.push(all.length);
      nodes.push(n as Text);
      all += (n as Text).data;
    }
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    // Exact characters, but any whitespace (or none, across elements) between words, and dashes and quotes match their typographic variants.
    const pattern = words
      .map((wd) =>
        wd
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/[-‐‑–—]/g, "[-‐‑–—]")
          .replace(/['’‘]/g, "['’‘]")
          .replace(/["“”]/g, '["“”]'),
      )
      .join("\\s*");
    const locate = (i: number, end: boolean): [Text, number] => {
      let k = 0;
      while (k + 1 < nodes.length && (end ? starts[k + 1]! < i : starts[k + 1]! <= i)) k++;
      return [nodes[k]!, i - starts[k]!];
    };
    for (const flags of ["g", "gi"]) {
      let seen = 0;
      for (const m of all.matchAll(new RegExp(pattern, flags))) {
        const range = document.createRange();
        const [sn, so] = locate(m.index, false);
        const [en, eo] = locate(m.index + m[0].length, true);
        range.setStart(sn, so);
        range.setEnd(en, eo);
        const el = sn.parentElement as (HTMLElement & { checkVisibility?: () => boolean }) | null;
        if (!visibleRects(range).length || el?.checkVisibility?.() === false) continue;
        if (seen++ === nth) return range;
      }
    }
    return null;
  }

  function rangeOf(t: PageTarget): Range {
    if (t instanceof Element) {
      const r = document.createRange();
      r.selectNodeContents(t);
      return r;
    }
    const r = find(t.text, t.nth ?? 0);
    if (!r) throw new Error(`text not found on the page: ${JSON.stringify(t.text)}`);
    return r;
  }

  function lines(t: PageTarget): WebBox[] {
    const out: WebBox[] = [];
    const rects = visibleRects(rangeOf(t)).sort((a, b) => a.top - b.top || a.left - b.left);
    for (const b of rects) {
      // Same line: vertical overlap of more than half the smaller height.
      const prev = out.find(
        (o) => Math.min(o.y + o.height, b.bottom) - Math.max(o.y, b.top) > 0.5 * Math.min(o.height, b.height),
      );
      if (prev) {
        const x1 = Math.max(prev.x + prev.width, b.right);
        const y1 = Math.max(prev.y + prev.height, b.bottom);
        prev.x = Math.min(prev.x, b.left);
        prev.y = Math.min(prev.y, b.top);
        prev.width = x1 - prev.x;
        prev.height = y1 - prev.y;
      } else out.push({ x: b.left, y: b.top, width: b.width, height: b.height });
    }
    return out;
  }

  const union = (bs: WebBox[]): WebBox => {
    const x = Math.min(...bs.map((b) => b.x));
    const y = Math.min(...bs.map((b) => b.y));
    return {
      x,
      y,
      width: Math.max(...bs.map((b) => b.x + b.width)) - x,
      height: Math.max(...bs.map((b) => b.y + b.height)) - y,
    };
  };

  function scroller(t: PageTarget): Element {
    let el: Element | null = t instanceof Element ? t : (rangeOf(t).startContainer.parentElement as Element | null);
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 4) return el;
    }
    return document.scrollingElement ?? document.documentElement;
  }

  function scrollTo(t: PageTarget, opts: { at?: number; ms?: number } = {}): Promise<WebBox> {
    const box = union(lines(t));
    const sc = scroller(t);
    const view = sc === document.scrollingElement ? innerHeight : sc.clientHeight;
    const top = sc === document.scrollingElement ? 0 : sc.getBoundingClientRect().top;
    const want =
      box.height > view * 0.7 ? box.y - top - view * 0.15 : box.y - top + box.height / 2 - view * (opts.at ?? 0.42);
    const from = sc.scrollTop;
    // Already comfortably in view: stay. Small moves only jiggle the page, and scrolling up wakes hide-on-scroll headers.
    const rel = box.y - top;
    const inView = rel > view * 0.15 && rel + box.height < view * 0.8;
    const to = inView && opts.at === undefined ? from : Math.max(0, Math.min(from + want, sc.scrollHeight - view));
    const dist = Math.abs(to - from);
    const ms = opts.ms ?? Math.min(1600, Math.max(600, 400 + dist * 0.5));
    const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
    // "instant" overrides a page's CSS scroll-behavior: smooth, which would otherwise lag behind every step.
    const set = (y: number) => sc.scrollTo({ top: y, behavior: "instant" as ScrollBehavior });
    return new Promise((done) => {
      const t0 = performance.now();
      let last = NaN;
      let still = 0;
      // Done when the box has not moved for 4 frames (late layout shifts, sticky headers).
      const settle = () => {
        const b = union(lines(t));
        still = Math.abs(b.y - last) < 0.5 ? still + 1 : 0;
        last = b.y;
        if (still >= 4 || performance.now() - t0 > ms + 1500) done(b);
        else requestAnimationFrame(settle);
      };
      const step = (now: number) => {
        const u = Math.min(1, (now - t0) / ms);
        set(from + (to - from) * ease(u));
        requestAnimationFrame(u < 1 ? step : settle);
      };
      requestAnimationFrame(step);
    });
  }

  let layer: HTMLDivElement | null = null;
  function mark(t: PageTarget, opts: MarkOptions = {}): { box: WebBox; ms: number } {
    const ls = lines(t);
    if (!ls.length) throw new Error("the target has no visible text to mark");
    if (!layer || !layer.isConnected) {
      layer = document.createElement("div");
      layer.setAttribute("data-agu-marks", "");
      Object.assign(layer.style, {
        position: "absolute",
        left: "0",
        top: "0",
        width: "0",
        height: "0",
        zIndex: "2147483646",
        pointerEvents: "none",
      });
      document.documentElement.appendChild(layer);
    }
    const kind = opts.kind ?? "highlight";
    const color = opts.color ?? "#E8CB6A";
    const total = opts.ms ?? Math.min(1800, Math.max(500, ls.reduce((s, b) => s + b.width, 0) * 1.6));
    const sum = ls.reduce((s, b) => s + b.width, 0);
    let seed = ls.length * 7919 + Math.round(ls[0]!.x);
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    let delay = 0;
    ls.forEach((b) => {
      const dur = (total * b.width) / sum;
      const padX = Math.min(6, b.height * 0.2);
      const W = b.width + 2 * padX;
      const H = b.height;
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("width", String(W));
      svg.setAttribute("height", String(H + 8));
      svg.setAttribute("viewBox", `0 0 ${W} ${H + 8}`);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      if (kind === "highlight") {
        // A marker stroke: slightly wobbly top and bottom edges, ends a little slanted.
        const t0 = H * 0.12,
          b0 = H * 0.98;
        const p = (x: number, y: number) => `${x.toFixed(1)} ${(y + rnd() * H * 0.08).toFixed(1)}`;
        path.setAttribute(
          "d",
          `M ${p(rnd() * 3, t0)} C ${p(W * 0.33, t0)} ${p(W * 0.66, t0)} ${p(W, t0)} L ${p(W - 2 + rnd() * 3, b0)} C ${p(W * 0.66, b0)} ${p(W * 0.33, b0)} ${p(2, b0)} Z`,
        );
        path.setAttribute("fill", color);
        path.setAttribute("fill-opacity", String(opts.opacity ?? 0.35));
        svg.style.mixBlendMode = "multiply";
      } else {
        const y = H + 2;
        const p = (x: number) => `${x.toFixed(1)} ${(y + rnd() * 3).toFixed(1)}`;
        path.setAttribute("d", `M ${p(padX * 0.5)} C ${p(W * 0.3)} ${p(W * 0.6)} ${p(W - padX * 0.5)}`);
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", color);
        path.setAttribute("stroke-opacity", String(opts.opacity ?? 0.95));
        path.setAttribute("stroke-width", String(Math.max(2.5, H * 0.12)));
        path.setAttribute("stroke-linecap", "round");
      }
      svg.appendChild(path);
      Object.assign(svg.style, {
        position: "absolute",
        left: `${b.x + scrollX - padX}px`,
        top: `${b.y + scrollY}px`,
        overflow: "visible",
        clipPath: "inset(-4px 100% -4px 0)",
        transition: `clip-path ${dur}ms cubic-bezier(.3,.1,.4,1) ${delay}ms`,
      });
      layer!.appendChild(svg);
      svg.getBoundingClientRect(); // commit the start state so the transition runs
      svg.style.clipPath = "inset(-4px 0 -4px 0)";
      delay += dur;
    });
    return { box: union(ls), ms: Math.round(total) };
  }

  w.__aguWeb = {
    find,
    lines,
    box: (t) => union(lines(t)),
    scrollTo,
    mark,
    clear: () => layer?.replaceChildren(),
  };
}

/** The init script that installs `window.__aguWeb` (after the document exists). */
export const WEB_MARKS_SCRIPT = `(${installWebMarks.toString()})();`;

// ---- URL bar --------------------------------------------------------------------------------------------------

/** CSS px of the address strip burned into the top of a web recording. */
export const URL_STRIP = 28;

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A dark address strip (rendered to PNG and laid over the top of every frame): host in ink, the rest muted, mono. */
export function urlStripHtml(url: string, height = URL_STRIP): string {
  let scheme = "";
  let host = url;
  let rest = "";
  try {
    const u = new URL(url);
    scheme = `${u.protocol}//`;
    host = u.host;
    rest = `${u.pathname}${u.search}`.replace(/^\/$/, "");
  } catch {
    // not a URL: shown as it is
  }
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{margin:0;background:#101112}
.bar{box-sizing:border-box;height:${height}px;display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid #2B2C2D;
font:${Math.round(height * 0.46)}px "IBM Plex Mono",ui-monospace,Menlo,monospace;color:#8F8E88;white-space:nowrap;overflow:hidden}
.url{overflow:hidden;text-overflow:ellipsis} .host{color:#ECEAE3}
.lock{width:${Math.round(height * 0.3)}px;height:${Math.round(height * 0.22)}px;border:1.5px solid #8F8E88;border-radius:2px;position:relative;flex:none;margin-top:3px}
.lock:before{content:"";position:absolute;left:18%;right:18%;bottom:100%;height:${Math.round(height * 0.16)}px;border:1.5px solid #8F8E88;border-bottom:0;border-radius:4px 4px 0 0}
</style><div class="bar">${scheme === "https://" ? '<span class="lock"></span>' : ""}<span class="url">${escHtml(scheme)}<span class="host">${escHtml(host)}</span>${escHtml(rest)}</span></div>`;
}

/** Which URL the strip shows when: main-frame navigations (epoch s) mapped to clip seconds from `t0`. Pure. */
export function urlSegments(
  navs: { url: string; t: number }[],
  first: string,
  t0: number,
): { url: string; from: number }[] {
  const out: { url: string; from: number }[] = [{ url: first, from: 0 }];
  for (const n of navs) {
    const from = Math.max(0, Math.round((n.t - t0) * 100) / 100);
    const last = out[out.length - 1]!;
    if (n.url === last.url) continue;
    if (from <= last.from) last.url = n.url;
    else out.push({ url: n.url, from });
  }
  return out;
}

// ---- cookie banners -------------------------------------------------------------------------------------------

/** Buttons that refuse optional cookies, tried before any accept button (en, es, ca, fr, de, it). */
export const COOKIE_REJECT =
  /^\s*(reject( all)?( cookies)?|decline( all)?|deny( all)?|refuse( all)?|(accept |use )?(only )?(strictly )?(necessary|essential|required)( cookies)?( only)?|continue without accepting|rechazar( todo| todas)?( las cookies)?|(aceptar )?solo (las )?(necesarias|esenciales)|denegar|rebutjar( tot| totes)?|nom[eé]s (les )?necess[àa]ries|tout refuser|refuser( tout)?|continuer sans accepter|alle ablehnen|ablehnen|nur notwendige( cookies)?|rifiuta( tutto)?)\s*$/i;
export const COOKIE_ACCEPT =
  /^\s*(accept( all)?( cookies)?|allow( all)?( cookies)?|agree|i agree|ok|got it|aceptar( todo| todas)?( las cookies)?|acepto|acceptar( tot| totes)?|accepter( tout)?|tout accepter|alle akzeptieren|akzeptieren|accetta( tutto)?)\s*$/i;
/** Well-known consent platforms' buttons: reject first, accept as the fallback. */
export const COOKIE_REJECT_SELECTORS = [
  "#onetrust-reject-all-handler",
  "#CybotCookiebotDialogBodyButtonDecline",
  ".cmplz-deny",
  "#didomi-notice-disagree-button",
  ".cky-btn-reject",
  "[data-cookiefirst-action='reject']",
  ".iubenda-cs-reject-btn",
  "#cookiescript_reject",
];
export const COOKIE_ACCEPT_SELECTORS = [
  "#onetrust-accept-btn-handler",
  "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",
  ".cmplz-accept",
  "#didomi-notice-agree-button",
  ".cky-btn-accept",
  "[data-cookiefirst-action='accept']",
  ".iubenda-cs-accept-btn",
  "#cookiescript_accept",
];
