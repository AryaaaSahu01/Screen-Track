#!/bin/sh
# Test-only native snapshot coordinator. Requires existing task-owned PostgreSQL
# and Go+ffprobe containers. Creates NEW *_test DBs/private directories; no resets.
set -eu
umask 077
# Git Bash must pass container paths literally. This affects this process only.
export MSYS_NO_PATHCONV=1
# Fail closed instead of letting any database suite skip.
: "${INTEGRATION_OWNER_DATABASE_URL:?required}" "${INTEGRATION_APP_DATABASE_URL:?required}" "${INTEGRATION_WORKER_DATABASE_URL:?required}"
: "${INTEGRATION_BACKUP_OWNER_DATABASE_URL:?required}" "${INTEGRATION_BACKUP_APP_DATABASE_URL:?required}" "${INTEGRATION_BACKUP_WORKER_DATABASE_URL:?required}"
: "${INTEGRATION_RESTORE_OWNER_DATABASE_URL:?required}" "${INTEGRATION_RESTORE_APP_DATABASE_URL:?required}" "${INTEGRATION_RESTORE_WORKER_DATABASE_URL:?required}"
: "${MEDIA_TEST_POSTGRES_CONTAINER:?required}"
: "${MEDIA_TEST_GO_CONTAINER:?required}"
: "${MEDIA_TEST_GO_USER:?required}"
: "${MEDIA_TEST_BACKUP_DATABASE:?required}"
: "${MEDIA_TEST_RESTORE_DATABASE:?required}"
: "${MEDIA_TEST_CONTROL_HOST:?required}"
: "${INTEGRATION_RESTORE_CONTROL:?required}"
: "${INTEGRATION_RESTORE_ROOT:?required}"
for name in "$MEDIA_TEST_BACKUP_DATABASE" "$MEDIA_TEST_RESTORE_DATABASE"; do
 case "$name" in *[!a-z0-9_]*|'') echo 'Unsafe isolated database name' >&2; exit 1;; esac
 case "$name" in screen_track_*_test) :;; *) echo 'Only explicitly isolated test databases allowed' >&2; exit 1;; esac
done
test "$MEDIA_TEST_BACKUP_DATABASE" != "$MEDIA_TEST_RESTORE_DATABASE"
case "$INTEGRATION_RESTORE_ROOT" in /tmp/screen-track-lifecycle-*) :;; *) echo 'Only task-owned temporary root allowed' >&2; exit 1;; esac
test ! -e "$MEDIA_TEST_CONTROL_HOST"
mkdir -m 700 "$MEDIA_TEST_CONTROL_HOST"
for database in "$MEDIA_TEST_BACKUP_DATABASE" "$MEDIA_TEST_RESTORE_DATABASE"; do
 exists=$(docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" psql -XAt -U postgres -d postgres -c "SELECT 1 FROM pg_database WHERE datname='$database'")
 test -z "$exists" || { echo 'Existing database preserved; choose new test names' >&2; exit 1; }
 docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" createdb -T template0 -U postgres "$database"
 docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$database" -c "REVOKE CONNECT,TEMPORARY ON DATABASE $database FROM PUBLIC; GRANT CONNECT,CREATE ON DATABASE $database TO screen_track_owner; GRANT CONNECT ON DATABASE $database TO screen_track_app,screen_track_media_worker; REVOKE CREATE ON SCHEMA public FROM PUBLIC;"
done
docker exec --user "$MEDIA_TEST_GO_USER" "$MEDIA_TEST_GO_CONTAINER" mkdir -m 700 "$INTEGRATION_RESTORE_ROOT"
test_pid=''
finish(){
 if test -n "$test_pid" && kill -0 "$test_pid" 2>/dev/null;then kill "$test_pid" 2>/dev/null || :;wait "$test_pid" 2>/dev/null || :;fi
}
trap 'finish' EXIT HUP INT TERM
if test "$#" -eq 0;then set -- go test -race -count=1 -v ./...;fi
docker exec --user "$MEDIA_TEST_GO_USER" --env GOFLAGS='-buildvcs=false -p=1' --env GOCACHE=/tmp/screen-track-media-nonroot-cache \
 --env INTEGRATION_OWNER_DATABASE_URL --env INTEGRATION_APP_DATABASE_URL --env INTEGRATION_WORKER_DATABASE_URL \
 --env INTEGRATION_BACKUP_OWNER_DATABASE_URL --env INTEGRATION_BACKUP_APP_DATABASE_URL --env INTEGRATION_BACKUP_WORKER_DATABASE_URL \
 --env INTEGRATION_RESTORE_OWNER_DATABASE_URL --env INTEGRATION_RESTORE_APP_DATABASE_URL --env INTEGRATION_RESTORE_WORKER_DATABASE_URL \
 --env INTEGRATION_RESTORE_CONTROL --env INTEGRATION_RESTORE_ROOT \
 --workdir /src "$MEDIA_TEST_GO_CONTAINER" "$@" >"$MEDIA_TEST_CONTROL_HOST/tests.log" 2>&1 &
test_pid=$!
attempt=0
while test ! -f "$MEDIA_TEST_CONTROL_HOST/ready";do
 if ! kill -0 "$test_pid" 2>/dev/null;then cat "$MEDIA_TEST_CONTROL_HOST/tests.log";wait "$test_pid";echo 'Test ended before quiescence' >&2;exit 1;fi
 attempt=$((attempt+1));test "$attempt" -le 1500 || { echo 'No quiesced checkpoint within five minutes' >&2;exit 1; }
 sleep 0.2
done
connections=$(docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" psql -XAt -U postgres -d postgres -c "SELECT count(*) FROM pg_stat_activity WHERE datname='$MEDIA_TEST_BACKUP_DATABASE'")
connections=$(printf "%s" "$connections" | tr -d "\r")
test "$connections" = 0 || { echo 'Source still has participating DB connections' >&2;exit 1; }
objects=$(docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" psql -XAt -U postgres -d "$MEDIA_TEST_RESTORE_DATABASE" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'")
objects=$(printf "%s" "$objects" | tr -d "\r")
test "$objects" = 0 || { echo 'Nonempty target preserved; refusing restore' >&2;exit 1; }
archive="/tmp/screen-track-lifecycle-backup-$MEDIA_TEST_RESTORE_DATABASE"
docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" sh -c 'umask 077; mkdir -m 700 "$1" && pg_dump -Fc -U postgres --file="$1/database.dump" "$2" && sha256sum "$1/database.dump"' sh "$archive" "$MEDIA_TEST_BACKUP_DATABASE"
docker exec --user "$MEDIA_TEST_GO_USER" "$MEDIA_TEST_GO_CONTAINER" sh -c 'umask 077; test -f "$1/source/.storage-id" && tar -C "$1/source" -cf "$1/media.tar" . && mkdir -m 700 "$1/target" && tar --no-same-owner -C "$1/target" -xf "$1/media.tar" && sync -f "$1/target" && sha256sum "$1/media.tar"' sh "$INTEGRATION_RESTORE_ROOT"
docker exec "$MEDIA_TEST_POSTGRES_CONTAINER" pg_restore --exit-on-error --single-transaction -U postgres --dbname="$MEDIA_TEST_RESTORE_DATABASE" "$archive/database.dump"
printf '%s\n' native_snapshot_restored >"$MEDIA_TEST_CONTROL_HOST/restored"
result=0
wait "$test_pid" || result=$?
test_pid=''
cat "$MEDIA_TEST_CONTROL_HOST/tests.log"
finish
exit "$result"
