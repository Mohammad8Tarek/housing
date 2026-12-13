#!/usr/bin/env bash
# مقارنة عدد الصفوف في كل جدول بين قاعدتين (بعد النقل)
# Compare exact row counts of every table in two databases, e.g. the old
# Railway Postgres and the new Supabase one after a restore. Read-only on
# both sides: it only runs SELECT count(*). Prints only table names and
# counts, never row data.
#
# Usage / الاستخدام:
#   scripts/db/compare-counts.sh --from "$OLD_DATABASE_URL" --to "$NEW_DATABASE_URL"
# Exit code 0 = every table matches, 1 = at least one difference.
set -euo pipefail

FROM=""
TO=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --to)   TO="$2"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "compare-counts.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ -n "$FROM" && -n "$TO" ]] || { echo "compare-counts.sh: --from and --to are required" >&2; exit 2; }

# The app's tables: public + every tenant schema, without Postgres or
# Supabase system schemas.
LIST_SQL="SELECT format('%I.%I', table_schema, table_name)
  FROM information_schema.tables
  WHERE table_type = 'BASE TABLE'
    AND table_schema NOT IN ('information_schema','extensions','auth',
      'storage','realtime','graphql','graphql_public','vault','pgsodium',
      'pgsodium_masks','supabase_functions','supabase_migrations','net',
      'cron','pgbouncer','_realtime','_analytics')
    AND table_schema NOT LIKE 'pg\_%'
  ORDER BY 1"

counts() {
  local url="$1" t
  psql "$url" -XAtq -c "$LIST_SQL" | while IFS= read -r t; do
    printf '%s\t%s\n' "$t" "$(psql "$url" -XAtq -c "SELECT count(*) FROM $t")"
  done | LC_ALL=C sort
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
counts "$FROM" > "$tmp/from.tsv"
counts "$TO" > "$tmp/to.tsv"

LC_ALL=C join -t $'\t' -a1 -a2 -e MISSING -o 0,1.2,2.2 "$tmp/from.tsv" "$tmp/to.tsv" |
  awk -F'\t' '
    { n++ }
    $2 != $3 { printf "DIFF  %s  old=%s new=%s\n", $1, $2, $3; bad = 1 }
    END {
      if (bad) exit 1
      printf "OK: %d tables, every row count matches\n", n
    }'
