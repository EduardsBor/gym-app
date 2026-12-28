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
)
mapfile -t blob_pins < pins.txt
mapfile -t sha_pins < pins.sha256
[[ "${#blob_pins[@]}" == 7 && "${#sha_pins[@]}" == 7 ]]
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
printf 'PASS: 7/7 Git blob IDs and SHA-256 values\n'
