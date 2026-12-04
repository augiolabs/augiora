# Cost and scale estimate

Written 2026-11-20. Measured numbers come from the dev environment (`spend_log`, stored parts, a real browser load of `agu-dev.fuszti.com`); prices come from the vendors' pages read the same day. Everything marked **assumption** is a guess to replace with pilot data. All amounts are USD, before VAT.

## Short version

- **AI is the cost; infrastructure is a flat $5 a month.** One follow-up costs about **$0.03** (range $0.02 to $0.05), and about three quarters of that is the Gemini voice.
- **Cloudflare stays near $5 a month** (the Workers Paid minimum) up to about 250,000 readers a month. At a million readers a month it is still only about $13 to $37.
- **One reader costs about $0.0017 a month in AI**, if 6% of readers ask one follow-up (**assumption**). 10,000 readers a month is about $17.
- **The Gemini voice price doubles on 2027-01-01** ($9 to $18 per million audio tokens). Voice the main threads before then; voiced audio is stored and never paid for again.
- **Current prod limits cap the damage.** 3 questions a day means at most about $7.65 a month even if every question hits the ceiling, and about $2.50 a month typically.

## What one follow-up costs

Measured on dev: a question answered with 6 model calls cost $0.0060, one with 4 calls $0.0043, and one refused after 12 calls $0.0122 (about $0.001 per call). Two stored answers had 729 and 749 spoken characters, 52.6 s and 48.7 s of audio (14.6 characters a second), and 2.53 MB and 2.35 MB as WAV.

| Part | Cost | Basis |
|---|---|---|
| Model (`deepseek/deepseek-v4.1-flash` via OpenRouter), answered | $0.0050, $0.0053 with the credit fee | measured, 4 to 6 calls; OpenRouter adds 5.5% (minimum $0.80) when you buy credits and no markup on inference |
| Voice (`gemini-3.8-flash-tts`), 51 s | **$0.0231 from 2027-01-01**, $0.0116 until 2026-12-31 | 25 audio tokens a second, $18 per million output tokens from 2027 ($9 until then), plus about 300 input tokens at $1 ($0.50) per million |
| Word timing (Workers AI Whisper) | $0.0004 | $0.0005 per audio minute; a spoken question adds $0.00005 |
| Web search (Tavily), only when the agent searches | $0.008 | 1,000 free credits a month, then $0.008 a credit; 1 credit per basic search is **assumed** |
| Workers, Workflows, D1, R2 | under $0.0002 | at the Paid plan's overage rates, see below |
| **Answered follow-up** | **about $0.030**, range $0.019 to $0.054 | base: 20% of questions search |
| Refused follow-up (model gave up) | about $0.013 | measured at 12 calls; the per-question cap `AGU_MAX_RUN_USD` is $0.05 |
| **Blended** | **about $0.028**, range $0.019 to $0.042 | 15% of questions refused (1 of 3 on dev, 1 in 4 before the extra turn was allowed: **assumption**) |

How the range is built:

| | Voice | Model per answer | Refused | Search | Result per follow-up |
|---|---|---|---|---|---|
| Low | `gemini-3.8-flash-lite-tts` ($12 per million from 2027), 51 s | $0.003 | 10% | none | $0.019 |
| Base | `gemini-3.8-flash-tts`, 51 s | $0.005 | 15% | 20% | $0.028 |
| High | `gemini-3.8-flash-tts`, 75 s answers | $0.015 | 30% | 50% | $0.042 |

Hard ceiling for one question: the model cap ($0.05) before the answer is refused, or just under it plus a long voiced answer, about **$0.085**.

The model's price depends on which provider OpenRouter routes to: the page lists this model from $0.05 to $0.30 per million input tokens and $0.34 to $1.20 per million output tokens. The measured cost already reflects the routing that happened; treat it as good to a factor of two or three.

The spend log in the code counts voice at $0.00003 per character, about $0.022 for a typical answer. That is right for 2027 prices and twice the real cost until the end of 2026.

## What publishing an augio costs

A creator pays for the voice once; it is stored and reused. At 14.6 characters a second, Valencia (2,538 characters, about 174 s) costs **$0.039 to voice until 2026-12-31 and $0.079 from 2027-01-01**, plus $0.0014 of word timing. This replaces my earlier "about $0.10", which used the 2027 price per character and rounded up. The silent test voice is free. Ten augios of three minutes a month cost under $1 to voice.

## Per month, by number of readers

Assumptions: 6% of readers ask one follow-up (**assumption, the biggest unknown**), base per-follow-up cost of $0.028, a reader opens an augio with about 10 Worker requests, a follow-up needs about 40 (the player polls every 2 s for 55 to 76 s), 18 Workflow steps and 20 D1 rows written per follow-up, 0.6 s of CPU per follow-up (the last three are **assumptions**), Workers Paid plan.

| Readers a month | Follow-ups | AI, base | AI, low to high | Cloudflare | Total, base |
|---|---|---|---|---|---|
| 1,000 | 60 | $1.67 | $1.11 to $2.51 | $5 | about $7 |
| 10,000 | 600 | $16.67 | $11.08 to $25.12 | $5 | about $22 |
| 100,000 | 6,000 | $166.69 | $110.85 to $251.22 | $5 to $7.50 | about $172 |
| 1,000,000 | 60,000 | $1,666.88 | $1,108.49 to $2,512.17 | $13 to $37 | about $1,690 |

The Cloudflare range at a million readers: Workers $6.24 (12.4 million requests) plus Workflow steps $4.64 (1.08 million) plus R2 audio $2.01 in the first month, or $25.77 in month 12 if follow-up audio is never deleted. D1 stays inside its included 50 million rows written.

**Budget check:** the spec's $20 a month for AI buys about 720 follow-ups a month at base 2027 prices, or about 1,100 at the 2026 voice price.

**What to charge a creator:** break-even is about **$28 per 1,000 follow-ups** at 2027 prices ($18 in December 2026). A prepaid credit with a margin sits on top of that.

## Where the money goes, and what moves it

| Lever | Effect |
|---|---|
| Shorter follow-up narration | Voice is linear in seconds: 51 s to 30 s saves about 40% of the voice, about 30% of the follow-up |
| `gemini-3.8-flash-lite-tts` | Voice $0.0231 to $0.0155 (one third cheaper); the voice quality for the `Sulafat` style needs a listening test first |
| Voice every main thread before 2027-01-01 | The doubled price applies only to new audio |
| Limit refusals | A refused question costs about $0.013 and gives the reader nothing; the model is the cheap part, so this matters for quality, not spend |
| Model price | The model is about 18% of a follow-up; a cheaper model saves little |

## Cloudflare in detail

Prices checked 2026-11-20 on the vendors' pages.

| Service | Free | Paid (Workers Paid, $5 a month minimum) | At this app's scale |
|---|---|---|---|
| Worker requests | 100,000 a day, 10 ms CPU each | 10 million a month included, then $0.30 per million; 30 million CPU ms included, then $0.02 per million; no duration charge | Opening `claude-code-setup` and playing 25 s measured 3 Worker requests (the API document and 2 audio files); static files are free. The 10 per view above is an **assumption** for a full watch with extra range requests. A follow-up is about 40, mostly status polls. |
| Workflows | 3,000 steps a day, 10 ms CPU per step, 100 running at once | 500,000 steps a month included, then $0.80 per 100,000; 30 s CPU per step; 50,000 running at once | About 16 steps for an answered follow-up, up to about 28 for a refused one (**estimate**): about 30,000 follow-ups a month inside the included steps |
| D1 | 100,000 rows written and 5 million read a day, 5 GB | 50 million written and 25 billion read a month included, then $1.00 and $0.001 per million; 5 GB included, then $0.75 per GB-month | A follow-up stores about 9 KB: 100,000 follow-ups is under 1 GB |
| R2 | 10 GB-month, 1 million Class A, 10 million Class B | $0.015 per GB-month, $4.50 per million writes, $0.36 per million reads; **no download charge** | Follow-up audio is **2.4 MB each as WAV**, so 10 GB holds about 4,200 follow-ups. Main-thread audio is MP3 (4 parts, 1.2 MB). Valencia's version is 28.6 MB in all (it holds both MP4 and WebM, JPEG and WebP; a reader fetching one of each is **assumed**); downloads cost nothing. |
| Workers AI Whisper | 10,000 neurons a day free (about 214 audio minutes) | $0.0005 per audio minute; 720 requests a minute | Not a constraint |
| Turnstile | free | free | |

## Scalability limits other than money

- **Time to answer is 55 to 76 s.** Model calls run one after another (4 to 12 of them when measured; the cap is 20 since 2026-11-29), then the voice and the timing. More readers do not slow one answer down; Workflows run up to 100 instances at once on Free and 50,000 on Paid.
- **Gemini voice rate limits are not published** on the page I could read. Billing is prepaid; check the real-time limit for `gemini-3.8-flash-tts` in AI Studio before a traffic spike. Higher Gemini tiers need cumulative spend ($100 for tier 2).
- **The Free plan is enough for a closed pilot, not for public traffic.** Publishing measured 16 to 36 ms of CPU against a documented 10 ms limit that has not been enforced so far, and a Workflow step has 10 ms of CPU on Free against 30 s on Paid. By request count alone Free handles about 2,500 follow-ups a day (the status polling dominates). $5 a month removes all of these at once, which is decision 1 in the close-out message.
- **Follow-up audio and questions are kept forever.** At 6,000 follow-ups a month that is 14 GB of audio a month, $2.44 a month by month 12; at a million readers it is $26 a month and grows every month. An R2 lifecycle rule on `augios/*/*/followups/` (for example 90 days) caps it, and also limits how long a reader's questions stay stored. Not built yet.
- **Status polling every 2 s** costs about $0.000012 a follow-up on Paid, so it is a limit only on the Free plan. Backing off to 5 s after the first 10 s would halve it.

## What to measure in the pilot

1. Share of readers who ask a follow-up, and questions per asker (the 6% above is a guess).
2. Cost per follow-up by component: `SELECT kind, COUNT(*), SUM(units), SUM(usd_estimate) FROM spend_log GROUP BY kind` on the prod database, plus OpenRouter's and AI Studio's own bills (the log uses the 2027 voice price).
3. Refusal rate and seconds from question to playable answer.
4. The first real Gemini invoice for Valencia: the estimate is $0.039 for voicing, so a bill near $0.08 would mean the 2027 price already applies, and a bill far from either means the 25-tokens-a-second rate is off.

## Sources

Cloudflare: Workers pricing and limits, D1 pricing, R2 pricing, Workflows pricing and limits, Workers AI pricing and limits (developers.cloudflare.com). Google: Gemini API pricing and rate limits (aistudio.google.com/docs). OpenRouter: model page for `deepseek/deepseek-v4.1-flash` and FAQ on credit fees (openrouter.ai). Tavily: tavily.com/pricing. Measured: dev D1 `spend_log`, `questions` and `parts`, dev R2 object sizes through the audio route, and a Chromium load of `https://agu-dev.fuszti.com/fuszti/claude-code-setup`.
