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
| Turnstile | dummy token | Cloudflare's always-pass test keys | the real widget `augiora-prod` |
| Daily limits: all visitors / per visitor / per reading session / per augio / per creator | 3/2 (local vars), 10/30/100 defaults | 50/20/20/50/100 (counters shared in the preview D1) | 3/2/2/3/3 |
| Deployed by | you | `.github/workflows/preview.yml` on each PR push (PR2) | `.github/workflows/main.yml` on each merge to `main` |

All D1 databases and buckets live in Western Europe (`weur`), because questions are personal data.
The decisions behind this layout are in the prod/preview ledger (q1-q51). PRs cite those ids.

## The pipeline

`.github/workflows/main.yml` runs on every PR and every push to `main`:

1. **`typecheck + test`** and **`gitleaks`** (the full history, the binary pinned by checksum). These are the required checks on `main`.
2. **`deploy augiora.com`** runs on `main` only, in the GitHub environment `production`, which accepts only `main`. Its steps:
   1. Build the player (`npm run build:cloud`).
   2. Print a D1 Time Travel bookmark.
   3. Apply the migrations to `agu`.
   4. Run `wrangler deploy --env prod --secrets-file <tmp>`. The secrets JSON is built in the runner from the environment's secrets and deleted afterwards. Secrets ship with the version, atomically.
   5. Run the free smoke `node scripts/smoke.mjs https://augiora.com --sitekey --augio fuszti/codebase-tour`.

   Any failure opens a GitHub issue labelled `prod-incident`. Prod is **not** rolled back automatically (see [Rollback](#rollback)).
3. **`migrate the preview D1`** runs on `main` only and applies new migrations to `agu-preview`, so the previews keep up.

Fork PRs get CI without secrets and no preview. No workflow uses `pull_request_target`. Dependabot PRs run CI only.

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
| `RATE_SECRET` | fixed | fixed | Random, `openssl rand -hex 32`. It keys the visitor HMAC behind the daily limits. |
| `SESSION_SECRET` | fixed | fixed | Random. It signs reading-session tokens. |
| `TURNSTILE_SECRET` | no (public test secret as a var) | yes | The secret of the widget `augiora-prod`. |

Environment variables: `CLOUDFLARE_ACCOUNT_ID` in both environments. `TURNSTILE_SITEKEY` is in `production`, and also in `env.prod.vars`.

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

## Smoke

`node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey]` is free: it asks no question and calls no
model or voice. It checks:
- `/api/config`;
- `/` (302 to `ROOT_REDIRECT`, or 200);
- the player shell;
- with `--augio`, the augio API and an HTTP range read of its first audio file.

Asking a real question stays a manual check, or runs on the `try-question` label once PR2 lands.

## Rollback

- **Code:** `npx wrangler rollback --env prod` returns to the previous version. `npx wrangler deployments list --env prod` shows the versions, tagged with the commit.
- **Data:** the deploy log prints a D1 Time Travel bookmark before migrating. Restore it with:
  `npx wrangler d1 time-travel restore agu --env prod --bookmark <bookmark>`.
  You can also restore to a point in time with `--timestamp <RFC3339>` (within the last 30 days).
- Roll back the code first, then the data, when a migration is the cause. Then revert the PR on `main`, so the next merge does not deploy it again.

## Cleaning up a preview by hand

A PR's preview is deleted when the PR closes. If that job fails, re-run it from the Actions tab. If re-running fails
too, delete the preview's pieces by hand:

```
npx wrangler delete --name agu-pr-<N> --force
npx wrangler workflows delete agu-ask-pr-<N>
npx wrangler d1 delete agu-pr-<N> -y                # only for migration PRs
npx wrangler r2 bucket delete agu-audio-pr-<N>      # only for migration PRs, after emptying it
```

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
