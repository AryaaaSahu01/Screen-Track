-- name: LockMediaBudget :exec
SELECT id FROM screen_track.media_budget WHERE id=true FOR UPDATE;

-- name: ConsumeMediaReadLimit :one
INSERT INTO screen_track.rate_limits (bucket,hits,expires_at)
VALUES (sqlc.arg(bucket)::bytea,1,statement_timestamp()+sqlc.arg(window_seconds)::integer*interval '1 second')
ON CONFLICT(bucket) DO UPDATE
SET hits=CASE WHEN rate_limits.expires_at<=statement_timestamp() THEN 1 ELSE rate_limits.hits+1 END,
    expires_at=CASE WHEN rate_limits.expires_at<=statement_timestamp() THEN EXCLUDED.expires_at ELSE rate_limits.expires_at END
WHERE rate_limits.expires_at<=statement_timestamp() OR rate_limits.hits<sqlc.arg(max_hits)::integer
RETURNING hits,expires_at;

-- name: MediaReadLimitState :one
SELECT expires_at,(hits>=sqlc.arg(max_hits)::integer AND expires_at>statement_timestamp())::boolean AS exhausted
FROM screen_track.rate_limits WHERE bucket=sqlc.arg(bucket)::bytea;

-- name: MediaReservations :one
SELECT staging_bytes::bigint,storage_bytes::bigint,global_open::bigint,account_open::bigint FROM screen_track.media_reservations();

-- name: GetMediaRequest :one
SELECT * FROM screen_track.media_requests WHERE account_id=screen_track.actor_id() AND request_id=$1;

-- name: InsertMediaRequest :one
INSERT INTO screen_track.media_requests(account_id,request_id,upload_id,operation,byte_offset,fingerprint,generation)
VALUES(screen_track.actor_id(),$1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *;

-- name: CreateMediaUpload :one
INSERT INTO screen_track.media_uploads(id,workspace_id,recording_id,account_id,request_id,artifact,content_type,representation,total_bytes,sha256,manifest_width,manifest_height,manifest_duration_ms,chunk_bytes,staging_reserved_bytes,storage_reserved_bytes,expires_at)
VALUES($1,$2,$3,screen_track.actor_id(),$4,$5,$6,sqlc.arg(representation)::text,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *;

-- name: GetMediaUpload :one
SELECT * FROM screen_track.media_uploads WHERE workspace_id=$1 AND recording_id=$2 AND id=$3;

-- name: LockMediaUpload :one
SELECT * FROM screen_track.media_uploads WHERE workspace_id=$1 AND recording_id=$2 AND id=$3 FOR UPDATE;

-- name: MediaEligibility :one
SELECT screen_track.media_eligible($1,$2,$3)::boolean AS eligible;

-- name: GetMediaChunk :one
SELECT * FROM screen_track.media_chunks WHERE upload_id=$1 AND byte_offset=$2;

-- name: InsertMediaChunk :one
INSERT INTO screen_track.media_chunks(upload_id,byte_offset,length_bytes,sha256,request_id)
VALUES($1,$2,$3,$4,$5) RETURNING *;

-- name: CommitMediaChunk :exec
UPDATE screen_track.media_chunks SET committed=true WHERE upload_id=$1 AND byte_offset=$2;

-- name: AdvanceMediaUpload :one
UPDATE screen_track.media_uploads SET received_bytes=received_bytes+sqlc.arg(chunk_length)::bigint
WHERE id=sqlc.arg(upload_id)::uuid AND received_bytes=sqlc.arg(expected_offset)::bigint AND state='uploading' RETURNING *;

-- name: ListMediaChunks :many
SELECT * FROM screen_track.media_chunks WHERE upload_id=$1 AND committed ORDER BY byte_offset LIMIT 4097;

-- name: QueueMediaUpload :one
UPDATE screen_track.media_uploads SET state='queued',state_changed_at=clock_timestamp() WHERE id=$1 AND state='uploading' AND received_bytes=total_bytes RETURNING *;

-- name: CancelMediaUpload :one
UPDATE screen_track.media_uploads SET state='cancelled',generation=generation+1,state_changed_at=clock_timestamp()
WHERE id=$1 AND state IN ('uploading','queued','rejected') RETURNING *;

-- name: RejectMediaUpload :one
UPDATE screen_track.media_uploads SET state='rejected',rejection_code=$2,state_changed_at=clock_timestamp()
WHERE id=$1 AND state='uploading' RETURNING *;

-- name: ReadyMediaArtifact :one
SELECT * FROM screen_track.media_uploads WHERE workspace_id=$1 AND recording_id=$2 AND artifact=$3 AND state IN('ready','unavailable');

-- name: WorkerMediaUpload :one
SELECT * FROM screen_track.media_uploads WHERE id=$1 AND generation=$2;

-- name: WorkerMediaAction :one
SELECT screen_track.media_encrypted_action($1,$2,$3,$4)::boolean AS changed;

-- name: MediaWorkerHeartbeat :exec
INSERT INTO screen_track.media_worker_heartbeats(id,seen_at) VALUES($1,clock_timestamp())
ON CONFLICT(id) DO UPDATE SET seen_at=EXCLUDED.seen_at;

-- name: RemoveMediaWorkerHeartbeat :exec
DELETE FROM screen_track.media_worker_heartbeats WHERE id=$1;

-- name: MediaWorkerReady :one
SELECT EXISTS(SELECT 1 FROM screen_track.media_worker_heartbeats WHERE seen_at > clock_timestamp()-interval '30 seconds')::boolean AS ready;
