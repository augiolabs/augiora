import "@fontsource/stix-two-text/400.css";
import "@fontsource/stix-two-text/400-italic.css";
import "@fontsource/stix-two-text/500.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
import { clipPlayback, frameAt, setTextMeasurer } from "../render/frame";
import { H, W, activeTheme } from "../render/theme";
import type { TimedPart } from "../scene/types";
import { askStatus, sendAsk, type AskInput } from "./ask";
import { ClipMedia } from "./clips";
import { PauseClock } from "./clock";
import { drawFrame } from "./draw";
import { fetchFeed, mergeFeed, pickRecorderType, safeHttpUrl } from "./feed";
import { Mic, type MicNotice, type MicState, type RecorderLike } from "./mic";
import { PhotoMedia } from "./photos";
import { parseRoute, type Route } from "./route";
import { browserStorage, createSessionStore } from "./session";
import { applyTheme } from "./theme";
import { createTokenSource, loadTurnstileApi } from "./turnstile";

const params = new URLSearchParams(location.search);
const POLL_MS = Number(params.get("poll")) || 5000;
// A ?feed= parameter pins the feed (the e2e harness), so it always means the legacy single-augio page.
const route: Route = params.has("feed") ? { mode: "legacy" } : parseRoute(location.pathname);
const FEED_URL = params.get("feed") ?? (route.mode === "augio" ? `${route.base}/feed` : "/api/feed");
// The private reading session: its token rides augio-mode requests and survives reloads in localStorage.
const session = createSessionStore({ storage: browserStorage(), fetchFn: fetch });

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const feedEl = $("feed");
const statusEl = $("status");
const transport = $<HTMLButtonElement>("transport");
const micBtn = $<HTMLButtonElement>("mic");
const form = $<HTMLFormElement>("ask-form");
const textEl = $<HTMLInputElement>("ask-text");
// Not id="turnstile": an element id becomes a property of window, which would shadow Cloudflare's window.turnstile.
const turnstileEl = $("turnstile-box");

type Section = {
  part: TimedPart;
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  overlay: HTMLButtonElement;
};

let parts: TimedPart[] = [];
const sections = new Map<number, Section>();
let active: Section | null = null;
let clock = new PauseClock([], 0);
let displayT = 0;
let holdReason: "blocked" | "question" | "ended" | null = null;
let advanceWhenNew = false;

const clipHost = document.createElement("div");
clipHost.className = "clip-media";
clipHost.setAttribute("aria-hidden", "true");
document.body.append(clipHost);
const clips = new ClipMedia(clipHost);
const photos = new PhotoMedia();

/** CORS mode lets Web Audio read the narration for the level meter. If that fails, narration falls back to a plain element. */
let useCors = true;
let audio = newAudio();

function newAudio(): HTMLAudioElement {
  const a = new Audio();
  if (useCors) a.crossOrigin = "anonymous"; // before the first src
  a.preload = "auto";
  a.addEventListener("ended", () => {
    if (a === audio) goNext();
  });
  a.addEventListener("play", syncTransport);
  a.addEventListener("pause", syncTransport);
  a.addEventListener("error", () => {
    if (a !== audio || !useCors || !a.src) return;
    // CORS refused (or the load failed): play again without Web Audio, level stays 0.
    useCors = false;
    analyser = null;
    levelBuf = null;
    const at = a.currentTime;
    audio = newAudio();
    audio.src = a.src;
    audio.currentTime = at;
    if (active) void tryPlay();
  });
  return a;
}

// ---- audio level for the monogram -------------------------------------------------------------
let ac: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let levelBuf: Uint8Array<ArrayBuffer> | null = null;
let level = 0;

/** Called from click or touchend only (iOS): makes the context, resumes it, routes narration through it once it runs. */
function unlockAudio(): void {
  if (!ac && useCors) {
    try {
      ac = new AudioContext();
    } catch {
      ac = null;
    }
  }
  if (!ac) return;
  if (ac.state === "running") routeIfRunning();
  else void ac.resume().then(routeIfRunning, () => {});
}

/** A suspended context would silence the element, so the element is routed only while the context runs. */
function routeIfRunning(): void {
  if (!ac || ac.state !== "running" || analyser || !useCors) return;
  try {
    const src = ac.createMediaElementSource(audio);
    const an = ac.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    an.connect(ac.destination);
    analyser = an;
    levelBuf = new Uint8Array(an.fftSize);
  } catch {
    analyser = null; // level stays 0
  }
}

function keepContextRunning(): void {
  if (ac && ac.state !== "running") void ac.resume().then(routeIfRunning, () => {});
}

function readLevel(): number {
  if (!analyser || !levelBuf || audio.paused) return (level = level * 0.8);
  analyser.getByteTimeDomainData(levelBuf);
  let sum = 0;
  for (const v of levelBuf) sum += ((v - 128) / 128) ** 2;
  const rms = Math.min(1, Math.sqrt(sum / levelBuf.length) * 4);
  return (level = Math.max(rms, level * 0.85));
}

// ---- status line ------------------------------------------------------------------------------
let statusTimer = 0;
function say(text: string, tone = "", ms = 8000): void {
  statusEl.textContent = text;
  if (tone) statusEl.dataset.tone = tone;
  else delete statusEl.dataset.tone;
  clearTimeout(statusTimer);
  if (text && ms) statusTimer = window.setTimeout(showIdle, ms);
}

/** The lasting status a passing message falls back to: the mic state. */
function showIdle(): void {
  if (mic.state === "listening") say("Listening… press play to send", "rec", 0);
  else if (mic.state === "on") say("Mic on · pause to speak", "", 0);
  else say("");
}

// ---- sections ---------------------------------------------------------------------------------
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const link = (text: string, url: string | undefined) => {
  const href = url ? safeHttpUrl(url) : null;
  if (!href) return document.createTextNode(text);
  const a = el("a", undefined, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
};

/** "Photo: <author>, <licence>, <source>" per photo the part shows, with the licence and the photo's page linked. */
function creditList(credits: NonNullable<TimedPart["credits"]>): HTMLElement {
  const ul = el("ul", "credits");
  ul.setAttribute("aria-label", "Photo credits");
  for (const c of credits) {
    const li = el("li");
    li.title = `Photo: ${c.author}, ${c.license}, ${c.source}`;
    li.append(`Photo: ${c.author}, `, link(c.license, c.licenseUrl), ", ", link(c.source, c.sourceUrl));
    ul.append(li);
  }
  return ul;
}

function buildSection(part: TimedPart): Section {
  const sec = el("section", "part");
  sec.dataset.n = String(part.n);
  sec.setAttribute("aria-label", `Part ${part.n}: ${part.title}`);

  const chrome = el("header", "chrome");
  const row = el("div", "row");
  if (part.kind === "followup") row.append(el("span", "sc tag", "AI follow-up"));
  else row.append(el("span", "sc num", `Part ${part.n}`));
  row.append(el("h2", "sc", part.title));
  chrome.append(row);
  if (part.followup) {
    chrome.append(el("p", "q", part.followup.question));
    if (part.followup.research && part.followup.sources.length > 0) {
      const ul = el("ul", "sources");
      for (const s of part.followup.sources.slice(0, 3)) {
        const href = safeHttpUrl(s.url);
        const li = el("li");
        if (href) {
          const a = el("a", undefined, s.title);
          a.href = href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          li.append(a);
        } else li.textContent = s.title;
        ul.append(li);
      }
      chrome.append(ul);
    }
  }
  if (part.credits?.length) chrome.append(creditList(part.credits));

  const stage = el("div", "stage");
  const canvas = el("canvas", "unplayed");
  const overlay = el("button", "overlay-play sc", "Play");
  overlay.type = "button";
  overlay.hidden = true;
  overlay.setAttribute("aria-label", "Play narration");
  overlay.dataset.testid = "play-overlay";
  overlay.addEventListener("click", () => {
    unlockAudio();
    resume();
  });
  stage.append(canvas, overlay);

  const foot = el("footer", "disclosure");
  if (part.n === 1)
    foot.textContent = "Narrated by an AI voice from the creator's script. Questions are answered by AI too.";

  sec.append(chrome, stage, foot);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d is not available");
  return { part, el: sec, canvas, ctx, overlay };
}

const observer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting || e.intersectionRatio < 0.6) continue;
      const s = sections.get(Number((e.target as HTMLElement).dataset.n));
      if (s && s !== active) activate(s, true);
    }
  },
  { root: feedEl, threshold: [0.6] },
);

function addParts(fresh: TimedPart[]): void {
  for (const p of fresh) {
    if (sections.has(p.n)) continue;
    const s = buildSection(p);
    sections.set(p.n, s);
    clips.prepare(p, active !== null && p.n === active.part.n + 1);
    photos.prepare(p, active !== null && p.n === active.part.n + 1);
    feedEl.append(s.el);
    observer.observe(s.el);
  }
}

// ---- playback ---------------------------------------------------------------------------------
function setHold(r: typeof holdReason): void {
  holdReason = r;
  if (!active) return;
  active.overlay.hidden = r === null;
  active.overlay.textContent = r === "ended" ? "Replay" : "Play";
  active.overlay.setAttribute("aria-label", r === "ended" ? "Replay part" : "Play narration");
  syncTransport();
}

function syncTransport(): void {
  const playing = !audio.paused && !audio.ended;
  transport.textContent = playing ? "Pause" : "Play";
  transport.setAttribute("aria-label", playing ? "Pause" : "Play");
}

async function tryPlay(): Promise<void> {
  const a = audio;
  try {
    await a.play();
    if (a === audio) setHold(null);
  } catch {
    if (a === audio) setHold("blocked");
  }
  syncTransport();
}

function activate(s: Section, play: boolean): void {
  if (active === s) return;
  mic.play(); // a new part starts playing: a recording in progress is sent, as play would
  advanceWhenNew = false;
  keepContextRunning();
  active = s;
  clips.prepare(s.part, true);
  photos.prepare(s.part, true);
  const next = sections.get(s.part.n + 1);
  if (next) {
    clips.prepare(next.part, true);
    photos.prepare(next.part, true);
  }
  audio.pause();
  audio.src = s.part.audioUrl;
  audio.currentTime = 0;
  clock = new PauseClock(s.part.pauses, s.part.durationSec);
  displayT = 0;
  if (s.canvas.width !== W) {
    s.canvas.width = W;
    s.canvas.height = H;
    s.canvas.classList.remove("unplayed");
  }
  for (const o of sections.values()) o.overlay.hidden = true;
  holdReason = null;
  if (play) void tryPlay();
  else syncTransport();
}

function resume(): void {
  if (!active) return;
  mic.play();
  advanceWhenNew = false;
  keepContextRunning();
  if (holdReason === "ended") {
    audio.currentTime = 0;
    clock.reset(0);
    displayT = 0;
  }
  void tryPlay();
}

function goNext(): void {
  if (!active) return;
  const next = sections.get(active.part.n + 1);
  if (!next) {
    advanceWhenNew = true;
    audio.pause();
    setHold("ended");
    return;
  }
  next.el.scrollIntoView({ behavior: "smooth", block: "start" });
  activate(next, true);
}

/** A pause of playback by the viewer or by the narration; with the mic on it starts recording. */
function pausePlayback(): void {
  if (!audio.paused && !audio.ended) audio.pause();
  syncTransport();
  startListening();
}

function startListening(): void {
  if (!active || !audio.paused || holdReason === "blocked" || holdReason === "ended") return;
  mic.pause({ part: active.part.n, second: audio.currentTime });
}

function togglePlayback(): void {
  unlockAudio();
  if (!audio.paused && !audio.ended) pausePlayback();
  else resume();
}

transport.addEventListener("click", togglePlayback);

feedEl.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("canvas")) togglePlayback();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== " " || e.repeat) return;
  if ((e.target as HTMLElement).closest?.("input, textarea, button, a, select")) return;
  e.preventDefault();
  togglePlayback();
});

// The first unlock must happen inside click or touchend, not pointerdown, or iOS keeps the audio locked.
for (const type of ["click", "touchend"]) {
  document.addEventListener(
    type,
    () => {
      unlockAudio();
      if (holdReason === "blocked") resume();
    },
    { capture: true },
  );
}

// ---- ask: text and voice ----------------------------------------------------------------------
declare global {
  interface Window {
    aguTurnstileToken?: () => string;
  }
}

/** The page's one token source: the config is read once, the widget renders once, every question gets a fresh token. */
const tokenSource = createTokenSource({
  fetchFn: fetch,
  loadApi: () => loadTurnstileApi(document, window),
  container: turnstileEl,
  show: (visible) => turnstileEl.classList.toggle("pending", visible), // reachable only while a challenge runs
  fallbackToken: import.meta.env.DEV ? "XXXX.DUMMY.TOKEN.XXXX" : "", // dev has no widget: Cloudflare's documented dummy token, which the local test secret accepts
});

/** Polls the question until it settles; a refusal or failure shows as text, a new part arrives through the feed. */
async function watchQuestion(id: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, Math.min(POLL_MS, 2000)));
    const s = await askStatus(fetch, id, askCtx());
    if (!s || s.status === "pending") continue;
    if (s.status === "refused") say(s.message ?? "That question cannot be answered here.", "", 15000);
    else if (s.status === "failed") say("Could not answer that one.");
    else if (route.mode === "augio") await poll(); // an augio page loads its answer now instead of polling all the time
    return;
  }
}

/** The augio half of an ask's context: where it goes and which session rides it; empty in legacy mode. */
function askCtx(): { base?: string; session?: string } {
  if (route.mode !== "augio") return {};
  return { base: route.base, session: session.peek(route.base) ?? undefined };
}

type AskAt = { part: number; second: number };

/** The e2e hook wins if defined; otherwise the widget's fresh single-use token (dev's dummy token above). Every Turnstile check spends one. */
const freshToken = async (): Promise<string> => window.aguTurnstileToken?.() ?? (await tokenSource.getToken());

async function submit(input: AskInput, at?: AskAt): Promise<boolean> {
  const augio = askCtx();
  if (augio.base && !augio.session) {
    // The session must exist before the question rides it. A mint spends its own Turnstile token; the question gets another.
    try {
      augio.session = await session.get(augio.base, freshToken);
    } catch {
      say("Could not start. Try again.");
      return false;
    }
  }
  const token = await freshToken();
  const { result, id } = await sendAsk(fetch, input, {
    part: at?.part ?? active?.part.n ?? 1,
    second: at?.second ?? audio.currentTime,
    token,
    ...augio,
  });
  if (result === "sent" && id) void watchQuestion(id);
  if (result === "sent") say("Sent. The answer arrives as a new part.");
  else if (result === "limited") say("Back tomorrow", "limit", 12000);
  // An augio ask answered 401 (session missing or invalid) looks like a start failure; nothing is cleared.
  else if (augio.base) say("Could not start. Try again.");
  else say("Could not send. Try again.");
  return result === "sent";
}

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = textEl.value.trim();
  if (!text) return;
  void submit({ kind: "text", text }).then((sent) => {
    if (sent) textEl.value = "";
  });
});

function typeInstead(msg: string): void {
  say(msg);
  textEl.focus();
}

const NOTICES: Record<MicNotice, string> = {
  unavailable: "Recording is not available here. Type your question.",
  denied: "No microphone access. Type your question.",
  failed: "Recording failed. Type your question.",
  empty: "The recording was empty. Type your question.",
};

const mic = new Mic<AskAt>({
  recorderType: () =>
    typeof MediaRecorder === "undefined" ? null : pickRecorderType((t) => MediaRecorder.isTypeSupported(t)),
  getUserMedia: () => {
    if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new Error("no getUserMedia"));
    return navigator.mediaDevices.getUserMedia({ audio: true });
  },
  createRecorder: (stream, mimeType) =>
    new MediaRecorder(stream as MediaStream, { mimeType }) as unknown as RecorderLike,
  now: () => performance.now(),
  send: (blob, at) => void submit({ kind: "audio", blob }, at),
  onState: (state: MicState) => {
    micBtn.setAttribute("aria-pressed", String(state !== "off"));
    micBtn.textContent = state === "off" ? "Mic off" : "Mic on";
    showIdle();
  },
  onNotice: (n) => typeInstead(NOTICES[n]),
});

// getUserMedia runs inside the click (iOS). Turning the mic on while paused starts listening right away.
micBtn.addEventListener("click", () => {
  const wasOff = mic.state === "off";
  void mic.toggle().then(() => {
    if (wasOff) startListening(); // no-op unless the mic came on
  });
});

// ---- frame loop -------------------------------------------------------------------------------
function frame(): void {
  requestAnimationFrame(frame);
  const s = active;
  if (!s) return;
  if (!audio.paused && !audio.ended) {
    const tick = clock.tick(audio.currentTime);
    displayT = tick.t;
    if (tick.stop === "pause") {
      // Rest just before the pause so the next word's caption does not show yet.
      displayT = Math.max(0, tick.t - 0.02);
      audio.pause();
      audio.currentTime = displayT;
      setHold("question");
      startListening();
    } else if (tick.stop === "end") {
      goNext();
    }
  }
  clips.sync(clipPlayback(s.part, displayT), !audio.paused && !audio.ended);
  drawFrame(
    s.ctx,
    frameAt(s.part, displayT, readLevel(), !audio.paused && !audio.ended),
    (key) => clips.source(key) ?? photos.source(key),
  );
}

// ---- feed -------------------------------------------------------------------------------------
/** The session header for augio-mode feed loads; nothing in legacy mode or before a session exists. */
function sessionHeaders(): Record<string, string> | undefined {
  if (route.mode !== "augio") return undefined;
  const token = session.peek(route.base);
  return token ? { "X-Agu-Session": token } : undefined;
}

/** Merges fresh parts in, builds their sections and advances when one arrived while holding at the end. */
function ingest(fresh: TimedPart[]): void {
  const merged = mergeFeed(parts, fresh);
  if (merged === parts) return;
  const first = parts.length;
  parts = merged;
  addParts(parts.slice(first));
  if (!advanceWhenNew) return;
  advanceWhenNew = false;
  const next = sections.get(parts[first]!.n);
  if (next) {
    next.el.scrollIntoView({ behavior: "smooth", block: "start" });
    activate(next, true);
  }
}

async function poll(): Promise<void> {
  try {
    ingest(await fetchFeed(FEED_URL, fetch, sessionHeaders()));
  } catch {
    /* the next poll tries again */
  }
}

/**
 * The first load, before anything is painted: the parts and the look to paint them in. An augio page reads GET <base>
 * (its config: title, creator and theme; and this session's follow-ups); the single-augio page reads its feed, whose
 * theme comes from the local build. When it fails, the default board is used and the next poll brings the parts.
 */
async function loadFirst(): Promise<TimedPart[]> {
  try {
    const res = await fetch(route.mode === "augio" ? route.base : FEED_URL, {
      cache: "no-store",
      headers: sessionHeaders(),
    });
    if (!res.ok) throw new Error(`load ${res.status}`);
    const body = (await res.json()) as {
      config?: { title?: unknown; creator?: unknown; theme?: unknown };
      theme?: unknown;
      parts?: TimedPart[];
    };
    const title = body.config?.title;
    if (typeof title === "string" && title) document.title = title;
    const creator = typeof body.config?.creator === "string" ? body.config.creator : "";
    await applyTheme(route.mode === "augio" ? body.config?.theme : body.theme, creator);
    return body.parts ?? [];
  } catch {
    await applyTheme(undefined);
    return [];
  }
}

async function loadFonts(): Promise<void> {
  const t = activeTheme();
  const faces = [`400 40px ${t.serif}`, `500 32px ${t.serif}`, `italic 400 44px ${t.serif}`, `400 30px ${t.mono}`];
  await Promise.all(faces.map((f) => document.fonts.load(f, "AaZz09 (/~-")));
  await document.fonts.ready;
}

function installMeasurer(): void {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return;
  setTextMeasurer((text, font, spacing) => {
    ctx.font = font;
    ctx.letterSpacing = `${spacing}px`;
    return ctx.measureText(text).width;
  });
}

async function main(): Promise<void> {
  const loaded = await loadFirst();
  await loadFonts();
  installMeasurer();
  requestAnimationFrame(frame);
  ingest(loaded);
  // The single-augio page keeps polling. An augio page only asks again for its own answer (watchQuestion) and when the tab
  // comes back to the front, so idle tabs cost the platform nothing; one deployment serves every creator's readers.
  if (route.mode === "legacy") setInterval(() => void poll(), POLL_MS);
  else document.addEventListener("visibilitychange", () => void (document.visibilityState === "visible" && poll()));
  const first = sections.get(parts[0]?.n ?? 1);
  if (first) activate(first, true);
  else say("No parts yet.");

  if (import.meta.env.DEV) {
    (window as unknown as { __agu: unknown }).__agu = {
      parts: () => parts,
      ops: (i: number, t: number, lvl = 0) => frameAt(parts[i]!, t, lvl),
      audioTime: () => audio.currentTime,
      audioPaused: () => audio.paused,
      activePart: () => active?.part.n ?? 0,
      clips: () => clips.state(),
      photos: () => photos.state(),
      /** Resolves once the active part's recordings show their frame at the held time and its photos have loaded. */
      clipsSettled: async () => {
        if (active)
          await Promise.all([clips.settled(clipPlayback(active.part, displayT)), photos.settled(active.part)]);
      },
      /** Jump to second `t` of part `n` and hold there (screenshots, layout checks). */
      seek: (n: number, t: number) => {
        const s = sections.get(n)!;
        s.el.scrollIntoView({ block: "start" });
        activate(s, false);
        audio.pause();
        audio.currentTime = t;
        displayT = t;
        setHold(null);
      },
    };
  }
}

void main();
