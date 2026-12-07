#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
if [ "$(sqlc version)" != 'v1.31.1' ]; then
    echo 'sqlc 1.31.1 is required' >&2
    exit 1
fi
snapshot=$(mktemp -d)
trap 'rm -rf "$snapshot"' EXIT HUP INT TERM
cp -R internal/db "$snapshot/db"
sqlc generate
if ! diff -ru "$snapshot/db" internal/db; then
    echo 'Generated bindings drifted; regenerate with sqlc 1.31.1.' >&2
    exit 1
fi
