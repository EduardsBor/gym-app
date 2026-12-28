#!/usr/bin/env bash
set -euo pipefail

bundle=$(cd "$(dirname -- "$0")" && pwd -P)
stage="${RUNNER_TEMP:?RUNNER_TEMP is required}/gymcaptain-p0-assets"
image=docker.io/library/postgres@sha256:da65aeb3d0418e47f1939a325595e6d33d2679bba09a8b52dbca501ce9f705f6
node_archive=node-v24.24.0-linux-x64.tar.xz
rest_archive=postgrest-v16.8-linux-static-x86-64.tar.xz

case "${1:-}" in
  prepare)
    umask 022
    mkdir -- "$stage"
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --max-time 120 --output "$stage/$node_archive" "https://nodejs.org/dist/v24.24.0/$node_archive"
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
      --max-time 120 --output "$stage/$rest_archive" "https://github.com/PostgREST/postgrest/releases/download/v16.8/$rest_archive"
    (cd "$stage" && sha256sum --strict --check "$bundle/linux-assets.sha256")
    mkdir -- "$stage/bin"
    tar -xJf "$stage/$node_archive" -C "$stage/bin" --strip-components=2 node-v24.24.0-linux-x64/bin/node
    tar -xJf "$stage/$rest_archive" -C "$stage/bin" postgrest
    docker pull --platform linux/amd64 "$image"
    printf 'PASS: pinned public dependencies staged\n'
    ;;
  test)
    bash "$bundle/verify-pins.sh"
    # The host has no mounted Docker socket inside the test container.
    # Only the read-only test bundle and verified executables are visible.
    docker run --rm --init --pull=never --platform linux/amd64 \
      --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
      --user postgres --tmpfs /tmp:rw,nosuid,nodev,size=512m,mode=1777 \
      --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=8m \
      --mount "type=bind,src=$bundle,dst=/qa,readonly" \
      --mount "type=bind,src=$stage/bin,dst=/qa-bin,readonly" \
      --workdir /qa --entrypoint /bin/bash "$image" /qa/container-test.sh
    ;;
  *)
    echo 'Usage: run-isolated.sh prepare|test' >&2
    exit 2
    ;;
esac
