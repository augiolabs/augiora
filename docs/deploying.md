# Deploying Augiora

Config lives in `wrangler.jsonc`. Its top level is the **local** configuration, and self-hosters start from it.
`env.preview` and `env.prod` are augiora.com's own cloud environments. GitHub Actions deploys them, and nothing
deploys from a laptop. Wrangler does not inherit bindings or vars into an environment, so each environment repeats them.

| | Local | PR preview | Prod |
|---|---|---|---|
| Worker | `wrangler dev --local` | `agu-pr-<N>` | `agu` |
| URL | localhost | `pr-<N>.augiora.com` | `augiora.com` (`www.` redirects to it) |
| D1 | simulated | `agu-preview` (shared), or `agu-pr-<N>` when the PR adds a migration | `agu` |
| R2 | simulated | `agu-audio-preview` (shared), or `agu-audio-pr-<N>` | `agu-audio` |
| Workflow | simulated | `agu-ask-pr-<N>` | `agu-ask` |
| Turnstile | dummy token | the real widget `augiora-preview` (QA pass for trusted previews) | the real widget `augiora-prod` |
| Daily limits: all visitors / per visitor / per reading session / per augio / per creator | 3/2 (local vars), 10/30/100 defaults | 50/20/20/50/100 (counters shared in the preview D1) | 3/2/2/3/3 |
| Deployed by | you | `preview-build.yml` + `preview-deploy.yml` (see below) | `.github/workflows/main.yml` on each merge to `main` |

All D1 databases and buckets live in Western Europe (`weur`), because questions are personal data.
The decisions behind this layout are in the prod/preview ledger (q1-q51). PRs cite those ids.

## The pipeline

`.github/workflows/main.yml` runs on every PR and every push to `main`:

1. **`typecheck + test`** (it also runs `npm run format:check` and `npm run lint`) and **`gitleaks`** (the full history, the binary pinned by checksum). These are the required checks on `main`. **`e2e`** runs the Playwright suite against a local Worker with fakes; it is not required and does not gate the deploy.
2. **`deploy augiora.com`** runs on `main` only, in the GitHub environment `production`, which accepts only `main`. Its steps:
   1. Build the player (`npm run build:cloud`).
   2. Print a D1 Time Travel bookmark.
   3. Apply the migrations to `agu`.
   4. Run `wrangler deploy --env prod --secrets-file <tmp>`. The secrets JSON is built in the runner from the environment's secrets and deleted afterwards. Secrets ship with the version, atomically.
   5. Run the free smoke and the key-health pings: `node scripts/smoke.mjs https://augiora.com --sitekey --augio fuszti/codebase-tour --health`.

   Any failure opens a GitHub issue labelled `prod-incident`. Prod is **not** rolled back automatically (see [Rollback](#rollback)).
3. **`migrate the preview D1`** runs on `main` only and applies new migrations to `agu-preview`, so the previews keep up.

Fork PRs get CI without secrets and no preview. No workflow uses `pull_request_target`. Dependabot PRs run CI only.

## PR previews

Every preview is a Worker `agu-pr-<N>` with the Workflow `agu-ask-pr-<N>`, served at `https://pr-<N>.augiora.com`.
Three workflows run it:

| Workflow | Runs as | Holds secrets | Does |
|---|---|---|---|
| `preview-build.yml` | the PR branch defines it (`pull_request`) | **no** | builds the PR and bundles the Worker (`wrangler deploy --dry-run --outdir`); uploads the bundle, the player files, `migrations/` and `wrangler.jsonc` as an artifact |
| `preview-deploy.yml` | **`main`** defines it (`workflow_run`) | yes (environment `preview`) | decides the tier, deploys the prebuilt bundle with `main`'s `wrangler.jsonc` and scripts, smokes it, sets the `preview` commit status, comments on the PR; deletes the preview when the PR closes |
| `preview-janitor.yml` | `main` (daily schedule) | yes | deletes previews of closed PRs and of PRs without a push for 14 days |

### Why the deploy lives in `main`

A Cloudflare token cannot be limited to some Workers or databases, so the preview deploy token could also change
prod. The `preview` environment therefore accepts **only `main`**. A `pull_request` workflow runs as the PR branch
defines it, and anyone who can push a branch could edit it, so none of those workflows get the token. A
`workflow_run` workflow always runs as `main` defines it. The deploy treats the PR's artifact as data: nothing in it
runs in the job. The PR number and commit come from GitHub's event, not from the artifact. The bindings, names and
domain come from `main`'s `env.preview`, never from the PR; only a trusted PR's plain vars do (see below).

### Tiers

| | Trusted: authors listed in the repo variable `PREVIEW_TRUSTED` (now `fuszti`; your coding agents push as you), with a branch in this repo | Everyone else (forks, other collaborators) |
|---|---|---|
| When | automatically, on every push | only with the label `preview` or `preview-real` (added by a maintainer), **and** after you approve each commit in the `preview-untrusted` environment ("Review deployments" in the Actions run) |
| Mode | real providers (preview keys) | `preview`: **fake mode**: `USE_FAKES`, no keys, no Workers AI, the bundled stand-in; costs nothing. `preview-real`: the preview keys. |
| Data | shared `agu-preview` and `agu-audio-preview`. A PR that adds a migration gets its own D1 and bucket. | always its own `agu-pr-<N>` D1 and `agu-audio-pr-<N>` bucket |
| Secrets in the Worker | provider keys, `RATE_SECRET`, `SESSION_SECRET`, `TURNSTILE_SECRET`, `HEALTH_TOKEN`, `QA_TOKEN` | `preview-real`: provider keys, `RATE_SECRET`, `SESSION_SECRET`, `TURNSTILE_SECRET`. `preview`: none. |
| Smoke | `--health`, `--augio`, and `--ask` with the `try-question` label | `--augio` with `preview-real`, else the basic checks |

**The approval matters.** A preview's Worker can read every secret it is given, and someone else's code could send
them out. Approve a commit only after reading its diff, and add `preview-real` only when you would trust that code
with the preview keys. The preview keys are capped (OpenRouter $5 in total); rotate them if in doubt.

**Own stores** (`scripts/preview-stores.sh`) start with `main`'s migrations, then the PR's new ones.
- "Seeded" means the `creators`, `augios` and `augio_versions` rows of `agu-preview`, plus every file of each live
  version, copied object by object. It takes about a minute.
- `api_tokens`, `questions` and the counters are never copied: they hold personal data and token hashes.

**Turnstile:** every preview has the real widget `augiora-preview`, so a bot that finds a preview URL cannot spend the
keys. Fake previews validate against Turnstile's always-pass test secret, because they hold no secrets.

**Changes to `wrangler.jsonc`:** a trusted preview uses the PR's own `env.preview.vars` (plain strings: limits,
models, `ROOT_REDIRECT`), so it shows what the PR will do. Bindings, names, routes and the domain always come from
`main`, and other people's previews always get `main`'s vars, so their PR cannot raise its own limits or cost cap.

### QA with a coding agent (no captcha)

Trusted previews accept the header `x-agu-qa: <QA_TOKEN>` instead of a Turnstile token. With it, `/api/config` hands
out no site key, so the player shows no widget. The token is in `.env.qa` (git-ignored, mode 600) and in the `preview`
environment. Prod and other people's previews never get it. Use it from Playwright:

```ts
const ctx = await browser.newContext({ extraHTTPHeaders: { "x-agu-qa": process.env.QA_TOKEN! } });
```

To rotate it, write a new value to `.env.qa` and run `gh secret set QA_TOKEN --env preview`. The next push to a
trusted PR picks it up.

### Migrations: expand, then contract

A migration runs **before** the new code deploys, so it must work with the code that is live now. Add columns and
tables in one PR, and drop or rename them only in a later PR, after no deployed code reads them. A failed migration
stops the job before `wrangler deploy`.

## Secrets and keys

Secrets never go in `wrangler.jsonc`, git or chat. They live in two GitHub environments, and the workflows hand them
to Wrangler.

| Secret | `preview` | `production` | Notes |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | yes | yes | One deploy token, with the permissions listed below. |
| `OPENROUTER_API_KEY` | `augiora-preview`, $5 total limit | `augiora-prod`, $10/month limit | Zero-data-retention routing is requested on every call. |
| `GEMINI_API_KEY` | yes | yes | Both keys come from the same Google project ("Augio"), because stored custom voice ids belong to a project. Prepaid credit plus the AI Studio spend cap are the hard ceiling. |
| `TAVILY_API_KEY` | `augiora-preview` | `augiora-prod` | Without it, the agent's one web search finds nothing. |
| `HEALTH_TOKEN` | fixed | fixed | Random. It guards `GET /api/health`, which the smoke calls. |
| `QA_TOKEN` | fixed (trusted previews only) | never | Random. It is the `x-agu-qa` header that skips Turnstile for coding-agent QA (see above). Your copy is in `.env.qa`. |
| `RATE_SECRET` | fixed | fixed | Random, `openssl rand -hex 32`. It keys the visitor HMAC behind the daily limits. |
| `SESSION_SECRET` | fixed | fixed | Random. It signs reading-session tokens. |
| `TURNSTILE_SECRET` | `augiora-preview` widget | `augiora-prod` widget | Not given to fake-mode previews. |

GitHub variables: `CLOUDFLARE_ACCOUNT_ID` in both environments, `TURNSTILE_SITEKEY` in `production` (also in `env.prod.vars`), and the repo variable `PREVIEW_TRUSTED` (comma-separated GitHub logins whose PRs get automatic real previews). Environments: `production` and `preview` accept only `main`; `preview-untrusted` holds no secrets and requires your approval.

To rotate a key, store the new value with `gh secret set NAME --env <preview|production>`, piping the value in so it
is never printed. Then re-run the deploy, or merge anything to `main`.

**Deploy token permissions** (Cloudflare → My Profile → API Tokens, token `augiora-github-deploy`):
- Account level: Workers Scripts Edit (this also covers Workflows), D1 Edit, Workers R2 Storage Edit, Account Settings Read, Workers Tail Read, Workers Observability Edit.
- Zone level, on `augiora.com` only: Workers Routes Edit, DNS Edit and Zone Read.

Plain vars live in `wrangler.jsonc`: `ROOT_REDIRECT` (where `/` goes, a same-site path), `AGU_MODEL`, `AGU_MAX_RUN_USD`,
the `*_DAILY_LIMIT`s and `TURNSTILE_SITEKEY`. Cloud environments set no `AGU_SLUG`: one deployment hosts many augios,
and each augio carries its language and voice in its `augio.json`.

## One-time setup (already done for augiora.com)

0. Upgrade to Workers Paid. Per-PR D1s exceed the Free plan's 10 databases. Then add a budget alert in Billing.
1. Register a workers.dev subdomain. Workflows need one even when every Worker uses a custom domain; this account uses `fuszti.workers.dev`.
2. Create the resources:
   - `npx wrangler d1 create agu --location weur` and `npx wrangler d1 create agu-preview --location weur`. Copy the printed ids into `wrangler.jsonc`.
   - `npx wrangler r2 bucket create agu-audio --location weur` and `npx wrangler r2 bucket create agu-audio-preview --location weur`.
3. Redirect `www.augiora.com` with a zone Redirect Rule:
   - Add a proxied DNS record `www`: A `192.0.2.1` (a discard address; the rule answers before any origin).
   - Add the rule: Rules → Redirect Rules → "Redirect from WWW to root", 301, keeping the path and query.
4. Create the GitHub environments `preview` and `production`. Limit `production` to the `main` branch, then add the secrets above.
5. Add the first creator to each database, then publish (next section).

## Creators and publishing

Creators are added by hand for now. The admin command creates a creator and a first token in D1, and writes the
token to a private, git-ignored file without printing it:

```
npm run admin -- creator add --handle fuszti --name "Fuszti" --env prod --save .env.augio
```

Use `--env preview` for the shared preview D1, where the creator works on every `pr-<N>.augiora.com`, or `--env local`.

Your augios live **outside this repo**, for example in `~/augio-content/<slug>/`. `content/` holds only the
`stand-in` fixture. Point the scripts at your folder:

- `AUGIO_CONTENT_DIR=~/augio-content npm run publish -- --slug <slug> --voice gemini --dry` prints how many characters a real run would voice. Cached parts cost nothing.
- `npm run publish -- --content-dir ~/augio-content --slug <slug> --voice gemini` voices the augio, uploads every file (each checked by its SHA-256) and publishes it. The link is `<API>/<handle>/<slug>`.
- `npm run codebase-source -- --dir ~/augio-content/codebase-tour [--check]` rebuilds the codebase tour's `source.md` from this repo's lines.
- The creator API lives under `/api/creator/`, with the scopes `read`, `publish`, `voice` and `tokens`. To hide an augio, call `POST /api/creator/augios/<slug>/hide`. Publishing it again makes it live.
- `POST /api/creator/speak` (scope `voice`) voices a script with the environment's Gemini key and Whisper timing and returns the audio and word times; `npm run publish -- --voice platform` uses it with `AUGIO_TOKEN` and `AUGIO_API`, so a creator holds no voice key. Each call is logged in `spend_log` (kind `speak`) and counted per creator per UTC day: `SPEAK_DAILY_LIMIT` (plain var, optional; default 200). A creator needs a token with the `voice` scope (`npm run admin -- creator add ... --scopes read,publish,voice`).
- For the creator's skills: `GET /api/contract` (public) returns the rules the Worker enforces as JSON, with a `contract` number. With a `read` token, `POST /api/creator/check?path=knowledge.json|augio.json` returns publish's verdict on one file, and `GET /api/creator/augios/<slug>/state` lists what the live version holds.

## Smoke

`node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey] [--health] [--ask] [--summary <file>]`. It
checks:
- `/api/config`;
- `/` (302 to `ROOT_REDIRECT`, or 200);
- the player shell;
- with `--augio`, the augio API and an HTTP range read of the augio's first audio file;
- with `--sitekey`, a real Turnstile site key (prod);
- with `--health`, `GET /api/health` using `$HEALTH_TOKEN`. That endpoint pings each provider's account endpoint
  (OpenRouter `/api/v1/key`, Gemini's model list, Tavily `/usage`) and spends nothing. It answers 401 without the
  token, and 503 naming the failing provider when a key is revoked or missing.
- with `--ask` (previews only, because it needs Turnstile's test keys), one real typed question, waiting up to 240 s
  for an answer or a refusal. This is the only check that spends money. It runs on a preview when the PR has the
  `try-question` label.

Everything except `--ask` is free.

## Rollback

- **Code:** `npx wrangler rollback --env prod` returns to the previous version. `npx wrangler deployments list --env prod` shows the versions, tagged with the commit.
- **Data:** the deploy log prints a D1 Time Travel bookmark before migrating. Restore it with:
  `npx wrangler d1 time-travel restore agu --env prod --bookmark <bookmark>`.
  You can also restore to a point in time with `--timestamp <RFC3339>` (within the last 30 days).
- Roll back the code first, then the data, when a migration is the cause. Then revert the PR on `main`, so the next merge does not deploy it again.

## Cleaning up a preview by hand

Closing a PR deletes its preview. The daily `preview-janitor` catches any cleanup that failed, and you can also run
it from the Actions tab. To delete one preview by hand, with a deploy token and the account id in the environment:

```
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... scripts/preview-delete.sh <N>
```

It deletes the Worker (and so its custom domain), the Workflow, and the PR's own D1 and bucket if it had them. It
empties the bucket first, because R2 refuses to delete a bucket that still holds objects.

## Cost guardrails

- **Cloudflare:** Workers Paid ($5 a month) plus usage. A budget alert of $20 a month is set under Billing. Cloudflare bills usage afterwards and has no prepaid balance, so keep the daily question limits low.
- **Prepaid providers** are the hard caps: Gemini credit plus the spend cap, and OpenRouter's balance plus each key's limit.
- **`AGU_MAX_RUN_USD`** caps only the model cost of one question. Voice and speech-to-text are not counted in it.

## Measured on the old dev environment, 2026-11-20 (Workers Free plan)

- **Publish CPU:**
  - `claude-code-setup` (14 files): 16 ms.
  - `valencia-sightseeing` (54 files, 9 Commons licence checks): 25 ms.
  - Uploads: 1-5 ms CPU each.
  - Reading an augio and serving media: 2 ms.
- **Follow-ups with the real model and voice:**
  - They took 55-76 s to answer.
  - They are private to the reading session.
  - The cheap model refused one question in three, after nine failed drafts.
- **QuickJS sandbox and Workflow steps:** they stayed inside the CPU limit. Three questions, one with web search and scripts, were answered in 60-82 s.
