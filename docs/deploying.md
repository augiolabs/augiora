# Deploying agu

One Cloudflare account, two cloud environments, plus local. Config: `wrangler.jsonc` (top level = local, `env.dev`, `env.prod`).

| | Local | Dev (cloud) | Prod (cloud) |
|---|---|---|---|
| Worker | `wrangler dev --local` | `agu-dev` | `agu` |
| URL | localhost | `agu-dev.fuszti.com` | `agu.fuszti.com` |
| D1 | simulated | `agu-dev` | `agu` |
| R2 | simulated | `agu-audio-dev` | `agu-audio` |
| Workflow | simulated | `agu-ask-dev` | `agu-ask` |
| Turnstile | dummy token | Cloudflare's always-pass test keys | real widget |
| Daily limits: all visitors / per visitor / per reading session / per augio / per creator | 3/2 (local vars), 10/30/100 defaults | 50/20/20/50/100 | 3/2/2/3/3 |

Wrangler does not inherit bindings or vars into an environment, so each one repeats them. Every wrangler command below takes `--env dev` or `--env prod`.

## Secrets and keys

Never in `wrangler.jsonc`, never in chat. Set each with `npx wrangler secret put NAME --env <env>` (the value is typed or piped, not printed):

| Secret | Notes |
|---|---|
| `OPENROUTER_API_KEY` | One key per environment, each with its own credit limit in OpenRouter. Zero-data-retention routing is requested on every call. |
| `GEMINI_API_KEY` | Both environments use the same Google project, because stored custom voice ids belong to a project. Prepaid credit plus the AI Studio monthly spend cap are the hard ceiling. |
| `TAVILY_API_KEY` | Optional; without it the agent's one web search finds nothing. |
| `RATE_SECRET` | Random per environment: `openssl rand -hex 32 \| npx wrangler secret put RATE_SECRET --env dev` |
| `SESSION_SECRET` | Random per environment, signs reading-session tokens. Upload through a JSON file and `wrangler secret bulk`, delete the file after (done for dev 2026-11-20). |
| `TURNSTILE_SECRET` | Prod only. Dev has Cloudflare's public test secret as a plain var. |

Plain vars (in `wrangler.jsonc`): `ROOT_REDIRECT` (where `/` goes, a same-site path), `AGU_MODEL`, `AGU_MAX_RUN_USD`, `GLOBAL_DAILY_LIMIT`, `VISITOR_DAILY_LIMIT`, `SESSION_DAILY_LIMIT`, `AUGIO_DAILY_LIMIT`, `CREATOR_DAILY_LIMIT`, `TURNSTILE_SITEKEY`. Cloud environments set no `AGU_SLUG` (that pins the old single-augio routes, which then answer 404): one deployment hosts many augios, and each augio carries its own language and voice in its `augio.json`. The Workers AI REST token in `.env.cloudflare` is for local scripts only and never goes into the Worker.

## First deploy of an environment (dev shown)

0. Once per account: Workflows need a registered workers.dev subdomain even when every Worker uses a custom domain (`wrangler deploy` stops at the Workflow step otherwise). Register one at `https://dash.cloudflare.com/<account id>/workers/subdomain`; this account uses `fuszti.workers.dev`.
1. Create the resources (they live in your account, free tier), in Western Europe because questions are personal data:
   `npx wrangler d1 create agu-dev --location weur` (copy the printed `database_id` into `env.dev.d1_databases` in `wrangler.jsonc`) and `npx wrangler r2 bucket create agu-audio-dev --location weur`.
2. Apply the migrations to the remote database: `npm run migrate:dev`.
3. Deploy once with `npm run deploy:dev` (step 5), then set the secrets (table above). `wrangler secret bulk <file> --env dev` takes a JSON file; build it from `.dev.vars` with a script that never prints values, plus a fresh `RATE_SECRET`, and delete the file afterwards.
4. Create the first creator and publish (next section).
5. `npm run deploy:dev` runs `npm run build:cloud` (the player into `dist/`, without the local `public/feed`) and deploys the Worker with those static assets. The custom domain route creates its DNS record because `fuszti.com` is on this account.
6. Smoke test: open the URL, press play, ask a typed question, watch `npx wrangler tail --env dev` (dev has Worker logs on) until the part appears, then check the audio plays on a real iPhone (microphone, autoplay, the answer arriving).

Roll back with `npx wrangler rollback --env dev`.

## Creators and publishing

Creators are added by hand for now. The command creates the creator and a first token in D1 and writes the token to a private, git-ignored file without ever printing it:

`npm run admin -- creator add --handle fuszti --name "Fuszti" --env dev --save .env.augio`

`.env.augio` then holds `AUGIO_TOKEN` and `AUGIO_API`. Publishing an augio from `content/<slug>/` (it needs an `augio.json` with title, language and voice):

- `npm run publish -- --slug <slug> --voice gemini --dry` prints the characters a real run would voice (cached parts cost nothing). Without `--voice` the free silent fake voice is used.
- `npm run publish -- --slug <slug> --voice gemini` voices, uploads every file (each checked by its SHA-256) and publishes. The link is `<API>/<handle>/<slug>`; each publish is a new version, and old versions stay served while the augio is live.
- The creator API lives under `/api/creator/` (scopes `read`, `publish`, `voice`, `tokens`; tokens are listed, created, rolled, paused and deleted there). Hide an augio with `POST /api/creator/augios/<slug>/hide`; publishing again makes it live.

## Measured on dev, 2026-11-20 (Workers Free plan)

- Publish CPU, from `wrangler tail --method POST` (a plain tail drops events under load): `claude-code-setup` (4 parts, 14 files) **16 ms**, `valencia-sightseeing` (4 parts, 54 files, 9 Commons licence checks, 2.9 s wall) **25 ms**. The documented Free limit is 10 ms per request, yet every publish succeeded. This is the owner's call, not settled here: if Cloudflare starts enforcing it (error 1102 on publish, which leaves the live version untouched), the options are Workers Paid ($5 a month) or moving the compile into a Workflow with one step per part (each step has its own CPU budget, so the compile would be split; that is a new task in the plan).
- Uploads (one PUT per file) 1-5 ms CPU each. Reading an augio and serving media 2 ms.
- Follow-ups, real model and voice: 55 s and 76 s to answer, spoken AI line first, private to the reading session (a second session and an anonymous reader see only the main thread; the other session's question id answers 404). One of three questions was refused after nine failed drafts by the cheap model, the known nondeterminism of `deepseek-v4.1-flash` drafts.
- A second creator sees an empty list, 404 on hide and on questions of the first creator's augio, and cannot upload into its slug.

## What the first dev deploys proved

- The agent's QuickJS sandbox and the Workflow steps inside the CPU limit. Checked 2026-11-19 on the Workers Free plan: three questions, including one with web search and scripts, were answered in 60-82 s with no CPU-limit error. Watch `wrangler tail` for CPU errors under load and upgrade to Workers Paid ($5 a month) if they appear.
- (Checked on the first dev deploy: a custom domain alone is not enough, Workflows need the workers.dev subdomain, see step 0.)
- Workers AI through the binding returns `segments[].words[]` the same way the REST API did in the probe.

## Prod checklist

- Real Turnstile widget created for hostname `agu.fuszti.com`; its site key in `env.prod.vars.TURNSTILE_SITEKEY`; `wrangler secret put TURNSTILE_SECRET --env prod`.
- Its own OpenRouter key with a credit limit; Gemini credit and spend cap confirmed.
- The launch gate in docs/spec.md: you rate 10 test follow-ups, including searched ones, and they pass the prompt-injection tests through questions and web pages.
- Only then embed in the blog (iframe with the microphone delegated to `agu.fuszti.com`).

## Cost guardrails

- Cloudflare bills usage afterwards and has no prepaid balance. Spend limits exist only for Workers and Durable Objects and are approximate, so set a budget alert (Billing, Billable Usage) and keep the daily question limits low.
- The prepaid providers are the hard caps: Gemini credit plus spend cap, OpenRouter balance plus per-key limit.
- `AGU_MAX_RUN_USD` caps the model cost per question only; voice and speech-to-text are not counted in it.
