#!/usr/bin/env bash
# `scripts/preview-stores.sh <N> <seed|empty>`: make sure PR <N> has its own D1 agu-pr-<N> and bucket agu-audio-pr-<N>
# (ledger q5, q33, q42), and print `db=agu-pr-<N>:<uuid>` for $GITHUB_OUTPUT.
#
# Runs in a trusted preview job (main's code, CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment). On
# creation it applies main's migrations. With "seed" it then copies the published augios from the shared preview
# stores: the creators, augios and augio_versions rows (never api_tokens, questions or counters, which hold personal
# data and secrets' hashes) and every file of each live version, object by object (no S3 key needed). The PR's own new
# migrations are applied afterwards by the caller, with the preview config.
set -euo pipefail
pr="$1"; mode="$2"
[[ "$pr" =~ ^[1-9][0-9]*$ ]] || { echo "bad PR number" >&2; exit 2; }
[[ "$mode" == seed || "$mode" == empty ]] || { echo "mode must be seed or empty" >&2; exit 2; }
db="agu-pr-$pr"; bucket="agu-audio-pr-$pr"
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
w() { npx --prefix "$root" wrangler "$@"; }

uuid_of() { w d1 list --json | jq -r --arg n "$1" '.[] | select(.name == $n) | .uuid'; }

created_db=false
if [ -z "$(uuid_of "$db")" ]; then
  w d1 create "$db" --location weur >&2
  created_db=true
fi
id="$(uuid_of "$db")"

if $created_db; then
  # A minimal config naming only this D1, to apply main's migrations to it.
  jq -n --arg db "$db" --arg id "$id" --arg m "$root/migrations" \
    '{name: "seed", compatibility_date: "2026-10-01", d1_databases: [{binding: "DB", database_name: $db, database_id: $id, migrations_dir: $m}]}' > "$tmp/seed.json"
  w d1 migrations apply "$db" --remote -c "$tmp/seed.json" >&2
  if [ "$mode" = seed ]; then
    w d1 export agu-preview --remote --no-schema --table creators --table augios --table augio_versions --output "$tmp/data.sql" >&2
    w d1 execute "$db" --remote --file "$tmp/data.sql" -y > /dev/null
  fi
fi

if ! w r2 bucket list | grep -q "^name: *$bucket\$"; then
  w r2 bucket create "$bucket" --location weur >&2
  if [ "$mode" = seed ]; then
    # Every file of each live version, plus its compiled feed.json, from the shared preview bucket.
    w d1 execute "$db" --remote --json --command \
      "SELECT a.creator_id, a.slug, v.version, v.manifest FROM augios a JOIN augio_versions v ON v.augio_id = a.id AND v.version = a.current_version WHERE a.status = 'live' AND v.manifest IS NOT NULL" \
      | jq -r '.[0].results[] | . as $r | "augios/\($r.creator_id)/\($r.slug)/\($r.version)/" as $p
          | ((.manifest | fromjson | .files[] | "\($p)\(.path)\t\(.contentType)"), "\($p)feed.json\tapplication/json")' > "$tmp/keys.tsv"
    echo "copying $(wc -l < "$tmp/keys.tsv") objects into $bucket" >&2
    export -f w; export root tmp bucket
    # shellcheck disable=SC2016
    xargs -P 6 -d '\n' -n 1 bash -c '
      IFS=$'"'"'\t'"'"' read -r key ct <<< "$0"
      f="$tmp/obj-$(printf %s "$key" | sha256sum | cut -c1-16)"
      w r2 object get "agu-audio-preview/$key" --remote --file "$f" > /dev/null 2>&1 \
        && w r2 object put "$bucket/$key" --remote --file "$f" --ct "$ct" > /dev/null 2>&1 \
        || { echo "copy failed: $key" >&2; exit 255; }
      rm -f "$f"' < "$tmp/keys.tsv"
  fi
fi

echo "db=$db:$id"
