export interface Env {
  DB: D1Database;
  AUDIO: R2Bucket;
  ASSETS: Fetcher;
  WORKFLOW: Workflow<{ id: string }>;
  /** Workers AI, for Whisper speech-to-text. Unused under USE_FAKES. */
  AI?: Ai;
  /** Local dev only: URL of scripts/local-whisper.py; when set it wins over the AI binding. */
  LOCAL_STT_URL?: string;
  USE_FAKES?: string;
  /** Which content/<slug>/ folder is the curated material; defaults to "stand-in". */
  AGU_SLUG?: string;
  GLOBAL_DAILY_LIMIT?: string;
  VISITOR_DAILY_LIMIT?: string;
  /** HMAC key for visitor counting. Only under USE_FAKES may it be missing. */
  RATE_SECRET?: string;
  /** Turnstile secret. Under USE_FAKES it defaults to Cloudflare's documented always-pass test secret. */
  TURNSTILE_SECRET?: string;
  /** Turnstile site key (public). Served to the player at GET /api/config; unset means the player shows no widget (local dev). */
  TURNSTILE_SITEKEY?: string;
  /** With it set and USE_FAKES not "true", follow-ups are voiced by Gemini TTS (and timed by Whisper). Secret, never in wrangler config. */
  GEMINI_API_KEY?: string;
  /** Gemini voice: a prebuilt name such as "Sulafat" or a stored custom voice id ("voice_..."). Defaults to Sulafat. */
  GEMINI_VOICE?: string;
  /** Gemini TTS model; defaults to gemini-3.8-flash-tts. */
  GEMINI_TTS_MODEL?: string;
  /** One short delivery cue for every utterance; empty means none. Defaults to a calm, clear teacher. */
  AGU_VOICE_STYLE?: string;
  /** Language of the narration as a BCP-47 primary tag ("en", "hu", "es"); Whisper needs it to place word times. Defaults to "en". */
  AGU_LANGUAGE?: string;
  /** With it set and USE_FAKES not "true", follow-ups are written by a real model on OpenRouter. Secret. */
  OPENROUTER_API_KEY?: string;
  /** With it set and USE_FAKES not "true", the agent's one web search goes to Tavily. Secret. */
  TAVILY_API_KEY?: string;
  /** Bearer token for GET /api/health (free provider key pings). Secret. Unset means the endpoint always answers 401. */
  HEALTH_TOKEN?: string;
  /** Trusted PR previews only: the `x-agu-qa` header value that skips Turnstile for coding-agent QA. Secret; never on prod. */
  QA_TOKEN?: string;
  /** HMAC key for reading-session tokens. Secret. Only under USE_FAKES may it be missing (a local default is used). */
  SESSION_SECRET?: string;
  /** Daily follow-up caps per reading session, per augio and per creator (defaults 10, 30, 100). */
  SESSION_DAILY_LIMIT?: string;
  /** Speak calls (POST /api/creator/speak) per creator per UTC day; default DEFAULT_SPEAK_DAILY_LIMIT. */
  SPEAK_DAILY_LIMIT?: string;
  AUGIO_DAILY_LIMIT?: string;
  CREATOR_DAILY_LIMIT?: string;
  /** Where `GET /` goes (302), e.g. "/fuszti/claude-code-setup"; unset means the static page answers. */
  ROOT_REDIRECT?: string;
  /** OpenRouter model id; defaults to deepseek/deepseek-v4.1-flash. */
  AGU_MODEL?: string;
  /** Spend cap per question in USD for the real model; unset means 0.05. A set but invalid value fails closed (503). */
  AGU_MAX_RUN_USD?: string;
}

export const useFakes = (env: Env): boolean => env.USE_FAKES === "true";
