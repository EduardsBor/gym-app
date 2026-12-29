#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")"
files=(
  sql/001_stage2.sql
  sql/004_preplay_consent_tombstone.sql
  sql/005_workout_history_draft.sql
  sql/005_workout_history_rollback.sql
  sql/005_workout_history_isolated.cjs
  sql/005_workout_history_postgrest.cjs
  vendor/supabase.js
  sql/006_catalog_state_draft.sql
  sql/006_catalog_state_rollback.sql
  sql/006_catalog_gateway.cjs
  sql/006_catalog_isolated.cjs
  sql/006_catalog_cases.cjs
)
mapfile -t blob_pins < pins.txt
mapfile -t sha_pins < pins.sha256
[[ "${#blob_pins[@]}" == 12 && "${#sha_pins[@]}" == 12 && "${#files[@]}" == 12 ]]
for i in "${!files[@]}"; do
  file="${files[i]}"
  [[ -f "$file" && ! -L "$file" ]]
  blob=$(git hash-object --no-filters -- "$file")
  digest=$(sha256sum -- "$file")
  [[ "${blob_pins[i]}" == "$blob  $file" && "${sha_pins[i]}" == "$digest" ]] || {
    echo "FAIL: input pin mismatch ($file)" >&2
    exit 1
  }
done
printf 'PASS: 12/12 Git blob IDs and SHA-256 values (7 history + 2 SQL + 3 catalogue tests)\n'
