#!/usr/bin/env bash
set -euo pipefail
umask 077

# This entry point provisions an empty cluster on the one disposable runner.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "$GITHUB_REPOSITORY" == EduardsBor/gym-app && "$GITHUB_REF" == refs/heads/main && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$RUNNER_TEMP" == /* && "$(id -u)" != 0 && "$(uname -s)" == Linux ]]
source_root=$(git rev-parse --show-toplevel)
[[ "$(git -C "$source_root" rev-parse HEAD)" == "$GITHUB_SHA" ]]

export LC_ALL=C.UTF-8 TZ=UTC
for var in ${!PG@}; do unset "$var"; done
bin=/usr/lib/postgresql/16/bin
for tool in initdb pg_ctl createdb psql; do [[ -x "$bin/$tool" ]]; done

scratch=$(mktemp -d "$RUNNER_TEMP/p03.XXXXXXXX")
socket="$scratch/socket"
data="$scratch/data"
mkdir -m 700 "$socket" "$scratch/npm"
stop() {
  if [[ -f "$data/postmaster.pid" ]]; then
    "$bin/pg_ctl" -D "$data" -m immediate -w stop
  fi
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

npm install --prefix "$scratch/npm" --no-audit --no-fund --ignore-scripts --no-save pg@8.16.3
export NODE_PATH="$scratch/npm/node_modules"

port=55437
db=p03_qa_4b5d8246
owner=p03_qa_owner
cluster=p03_offline_4b5d8246
"$bin/initdb" -D "$data" -U "$owner" --auth-local=trust --auth-host=reject
"$bin/pg_ctl" -w -t 30 -D "$data" -l "$scratch/postgres.log" \
  -o "-c listen_addresses= -k '$socket' -p $port -c unix_socket_permissions=0700 -c cluster_name=$cluster -c shared_preload_libraries=pg_cron -c cron.database_name=$db -c cron.use_background_workers=on -c cron.log_run=on" start

[[ -S "$socket/.s.PGSQL.$port" && "$(stat -c '%u:%a' "$socket")" == "$(id -u):700" ]]
psql_local=("$bin/psql" -X -w -v ON_ERROR_STOP=1 -h "$socket" -p "$port" -U "$owner")
guard=$("${psql_local[@]}" -d postgres -Atc "SELECT inet_server_addr() IS NULL AND current_database()='postgres' AND session_user='p03_qa_owner' AND current_setting('cluster_name')='p03_offline_4b5d8246' AND current_setting('listen_addresses')=''")
[[ "$guard" == t ]]
"$bin/createdb" -w -h "$socket" -p "$port" -U "$owner" "$db"
"${psql_local[@]}" -d "$db" -c "CREATE EXTENSION pg_cron"
"${psql_local[@]}" -d "$db" -c "SELECT current_setting('server_version') AS postgres, extversion AS pg_cron FROM pg_extension WHERE extname='pg_cron'"
node "$source_root/.github/p03-qa/P03-POSTGRES-QA.cjs" "$socket" "$source_root"
