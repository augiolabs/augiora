#!/usr/bin/env bash
# `scripts/preview-delete.sh <N>`: delete everything PR <N>'s preview owns (ledger q20, q42): the Worker agu-pr-<N> (its
# custom domain goes with it), the Workflow agu-ask-pr-<N>, and its own D1 agu-pr-<N> and bucket agu-audio-pr-<N> when
# it had them. Idempotent: a missing piece is skipped. Runs in a trusted job (main's code, CLOUDFLARE_API_TOKEN and
# CLOUDFLARE_ACCOUNT_ID set); also the manual cleanup in docs/deploying.md.
set -euo pipefail
pr="$1"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || { echo "bad PR number" >&2; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"
w() { npx --prefix "$root" wrangler "$@"; }
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
cf() { curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$@"; }

if w deployments list --name "agu-pr-$pr" > /dev/null 2>&1; then
  w delete --name "agu-pr-$pr" --force
else echo "no Worker agu-pr-$pr"; fi

if w workflows list 2>/dev/null | grep -q "agu-ask-pr-$pr "; then
  w workflows delete "agu-ask-pr-$pr"
else echo "no Workflow agu-ask-pr-$pr"; fi

if w d1 list --json | jq -e --arg n "agu-pr-$pr" '.[] | select(.name == $n)' > /dev/null; then
  w d1 delete "agu-pr-$pr" -y
else echo "no D1 agu-pr-$pr"; fi

bucket="agu-audio-pr-$pr"
if w r2 bucket list | grep -q "^name: *$bucket\$"; then
  # R2 refuses to delete a bucket that still holds objects, so empty it first, a page at a time.
  while :; do
    page="$(cf "$api/r2/buckets/$bucket/objects?per_page=1000")"
    echo "$page" | jq -e '.success' > /dev/null || { echo "could not list $bucket: $(echo "$page" | jq -c '.errors')" >&2; exit 1; }
    keys="$(echo "$page" | jq -r '.result[].key')"
    [ -z "$keys" ] && break
    echo "deleting $(printf '%s\n' "$keys" | wc -l) objects from $bucket"
    export -f w; export root bucket
    printf '%s\n' "$keys" | xargs -P 8 -d '\n' -n 1 bash -c 'w r2 object delete "$bucket/$0" --remote > /dev/null 2>&1'
  done
  w r2 bucket delete "$bucket"
else echo "no bucket $bucket"; fi
