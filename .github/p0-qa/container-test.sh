#!/usr/bin/env bash
set -euo pipefail
export PATH=/qa-bin:/usr/lib/postgresql/16/bin:/usr/bin:/bin
[[ "$(id -u)" != 0 && "$(uname -m)" == x86_64 ]]
[[ "$(node --version)" == v24.24.0 ]]
for entry in postgres initdb pg_ctl psql; do
  [[ "$("$entry" --version)" =~ PostgreSQL\)\ 16\.16([[:space:]]|$) ]]
done
[[ "$(postgrest --version)" =~ ^PostgREST\ 16\.8([[:space:]]|$) ]]
printf 'PASS: exact tool versions, Linux x86-64, unprivileged user\n'

# Keep raw synthetic payloads and server logs inside tmpfs.
log=$(mktemp /tmp/gc-p0-result.XXXXXXXX)
status=0
node sql/005_workout_history_isolated.cjs --isolated --postgrest >"$log" 2>&1 || status=$?
awk '
  /^schema gate (missing|stale) (SELECT|PATCH|UPSERT) [0-9][0-9][0-9] (PGRST204|42703|empty)$/ {print}
  /^P0 diagnostic (stale-open|missing-schema|migration|stale-schema|stale-close|fresh-open|fresh-http|fresh-close|fresh-verify|rollback-schema|pg-harness) (AssertionError|TypeError|SyntaxError|Error|Unknown) (unknown|(isolated|postgrest):[1-9][0-9]?[0-9]?[0-9]?(,(isolated|postgrest):[1-9][0-9]?[0-9]?[0-9]?)?(,(isolated|postgrest):[1-9][0-9]?[0-9]?[0-9]?)?)$/ {print}
  /^[Ii]solated SDK\/PostgREST gate passed$/ {sdk=1}
  /^Isolated PG gate passed, scratch retained at \/tmp\/gc-workout-pg-/ {pg=1}
  END {printf "Completed stages: SDK/PostgREST=%s PostgreSQL=%s\n", sdk?"yes":"no",pg?"yes":"no"; exit !(sdk&&pg)}
' "$log" || {
  echo "FAIL: one or more gate completion markers are absent" >&2
  if [[ "$status" == 0 ]]; then status=1; fi
}
printf 'Synthetic P0 harness exit status: %s\n' "$status"
exit "$status"
