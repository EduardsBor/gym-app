#!/usr/bin/env bash
set -euo pipefail

[[ "$#" == 2 && "$2" == "${RUNNER_TEMP:?RUNNER_TEMP is required}/gymcaptain-p0-bundle" ]] || {
  echo 'BLOCKED: unexpected staging path or arguments' >&2
  exit 2
}
overlay=$(cd "$(dirname -- "$0")" && pwd -P)
published=$1
bundle=$2
[[ "$(git -C "$published" rev-parse HEAD)" == b9f005150e4e0b3f098623d1795b3187fa7b662b ]] || {
  echo 'FAIL: public input revision mismatch' >&2
  exit 1
}
# Create a fresh ephemeral directory. An existing path is an error.
umask 022
mkdir -- "$bundle"
mkdir -- "$bundle/sql" "$bundle/vendor"
for file in sql/001_stage2.sql sql/004_preplay_consent_tombstone.sql vendor/supabase.js; do
  git -C "$published" cat-file blob "HEAD:$file" > "$bundle/$file"
done
for file in \
  sql/005_workout_history_draft.sql sql/005_workout_history_rollback.sql \
  sql/005_workout_history_isolated.cjs sql/005_workout_history_postgrest.cjs \
  sql/006_catalog_state_draft.sql \
  sql/006_catalog_state_rollback.sql \
  sql/006_catalog_gateway.cjs \
  sql/006_catalog_isolated.cjs \
  sql/006_catalog_cases.cjs \
  pins.txt pins.sha256 linux-assets.sha256 verify-pins.sh run-isolated.sh container-test.sh; do
  [[ -f "$overlay/$file" && ! -L "$overlay/$file" ]]
  cp -- "$overlay/$file" "$bundle/$file"
done
bash "$bundle/verify-pins.sh"
