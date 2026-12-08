-- name: LatestMediaArtifact :one
SELECT * FROM screen_track.media_uploads WHERE workspace_id=$1 AND recording_id=$2 AND artifact=$3
ORDER BY created_at DESC,id DESC LIMIT 1;

-- name: DeleteMedia :one
SELECT screen_track.media_delete($1,$2)::boolean AS changed;

-- name: MediaStorageIdentity :one
SELECT storage_id FROM screen_track.media_store_identity WHERE id=true;

-- name: ListMediaRecovery :many
SELECT * FROM screen_track.media_uploads WHERE id>sqlc.arg(after_id)::uuid AND
(state<>'deleted' OR staging_reserved_bytes>0 OR storage_reserved_bytes>0)
ORDER BY id LIMIT sqlc.arg(batch_size)::integer;

-- name: AllMediaChunks :many
SELECT * FROM screen_track.media_chunks WHERE upload_id=$1 ORDER BY byte_offset LIMIT 4097;

-- name: AnyMediaUpload :one
SELECT EXISTS(SELECT 1 FROM screen_track.media_uploads WHERE id=$1)::boolean AS found;

-- name: ObserveMediaOrphan :one
INSERT INTO screen_track.media_orphans(id) VALUES($1) ON CONFLICT(id) DO UPDATE SET last_seen_at=clock_timestamp() RETURNING *;

-- name: MediaUploadByID :one
SELECT * FROM screen_track.media_uploads WHERE id=$1;

-- name: MediaStoreInitialized :one
SELECT initialized FROM screen_track.media_store_identity WHERE id=true;

-- name: InitializeMediaStore :one
SELECT screen_track.media_initialize_store($1)::boolean AS initialized;

-- name: BeginMediaOrphanCleanup :one
UPDATE screen_track.media_orphans SET
 cleanup_attempts=least(cleanup_attempts+1,sqlc.arg(max_attempts)::integer),
 cleanup_blocked=cleanup_attempts>=sqlc.arg(max_attempts)::integer
WHERE id=sqlc.arg(orphan_id)::uuid AND NOT cleanup_blocked RETURNING cleanup_blocked;

-- name: ForgetMediaOrphan :exec
DELETE FROM screen_track.media_orphans WHERE id=$1;

