#!/bin/sh
set -eu
export GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off CGO_ENABLED=0
for command in api migrate media-worker local-runtime; do
 go build -mod=readonly -trimpath -buildvcs=false -o "/out/$command" "./cmd/$command"
done
