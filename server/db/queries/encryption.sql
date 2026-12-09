-- name: LockSigningAccount :exec
SELECT pg_advisory_xact_lock(hashtextextended('screen-track:signing:' || screen_track.actor_id()::text,0));

-- name: PurgeSigningChallenges :exec
DELETE FROM screen_track.signing_key_challenges WHERE account_id=screen_track.actor_id() AND expires_at<clock_timestamp()-interval '24 hours';

-- name: SigningLimits :one
SELECT (SELECT count(*) FROM screen_track.media_signing_keys WHERE account_id=screen_track.actor_id() AND revoked_at IS NULL)::bigint AS active_keys,
 (SELECT count(*) FROM screen_track.media_signing_keys WHERE account_id=screen_track.actor_id())::bigint AS total_keys,
 (SELECT count(*) FROM screen_track.signing_key_challenges WHERE account_id=screen_track.actor_id() AND consumed_at IS NULL AND expires_at>clock_timestamp())::bigint AS live_challenges,
 (SELECT count(*) FROM screen_track.signing_key_challenges WHERE account_id=screen_track.actor_id())::bigint AS retained_challenges;

-- name: SigningChallengeByRequest :one
SELECT * FROM screen_track.signing_key_challenges WHERE account_id=screen_track.actor_id() AND request_id=$1;

-- name: CreateSigningChallenge :one
INSERT INTO screen_track.signing_key_challenges(id,account_id,request_id,session_hash,key_id,public_key,nonce)
VALUES($1,screen_track.actor_id(),$2,$3,$4,$5,$6) RETURNING *;

-- name: LockSigningChallenge :one
SELECT * FROM screen_track.signing_key_challenges WHERE account_id=screen_track.actor_id() AND id=$1 AND session_hash=$2 FOR UPDATE;

-- name: ConsumeSigningChallenge :exec
UPDATE screen_track.signing_key_challenges SET consumed_at=clock_timestamp() WHERE id=$1 AND consumed_at IS NULL;

-- name: OwnSigningKey :one
SELECT * FROM screen_track.media_signing_keys WHERE account_id=screen_track.actor_id() AND key_id=$1;

-- name: InsertSigningKey :one
INSERT INTO screen_track.media_signing_keys(account_id,key_id,public_key)
VALUES(screen_track.actor_id(),$1,$2) ON CONFLICT DO NOTHING RETURNING *;

-- name: ListSigningKeys :many
SELECT * FROM screen_track.media_signing_keys WHERE account_id=screen_track.actor_id() ORDER BY key_id LIMIT 64;

-- name: RevokeSigningKey :one
UPDATE screen_track.media_signing_keys SET revoked_at=coalesce(revoked_at,clock_timestamp())
WHERE account_id=screen_track.actor_id() AND key_id=$1 RETURNING *;

-- name: LockActiveSigningKey :one
SELECT * FROM screen_track.media_signing_keys WHERE account_id=screen_track.actor_id() AND key_id=$1 AND revoked_at IS NULL FOR SHARE;

-- name: InsertMediaEncryption :exec
INSERT INTO screen_track.media_encryption(upload_id,account_id,signing_key_id,signed_generation,descriptor)
VALUES($1,screen_track.actor_id(),$2,$3,$4);

-- name: GetMediaEncryption :one
SELECT e.*,public_key::bytea,revoked_at::timestamptz FROM screen_track.media_encryption e
CROSS JOIN LATERAL screen_track.media_signer_identity(e.upload_id) k
WHERE e.upload_id=$1;
