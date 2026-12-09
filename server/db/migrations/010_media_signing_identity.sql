-- Public-only identity. Private keys and media keys never enter these tables.
CREATE TABLE screen_track.media_signing_keys (
 key_id text PRIMARY KEY CHECK(key_id ~ '^[0-9a-f]{64}$'),
 account_id uuid NOT NULL REFERENCES screen_track.accounts(id),
 public_key bytea NOT NULL CHECK(octet_length(public_key)=32),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revoked_at timestamptz,
 UNIQUE(account_id,key_id)
);
CREATE TABLE screen_track.signing_key_challenges (
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES screen_track.accounts(id),
 request_id uuid NOT NULL,
 session_hash bytea NOT NULL REFERENCES screen_track.sessions(token_hash) ON DELETE CASCADE CHECK(octet_length(session_hash)=32),
 key_id text NOT NULL CHECK(key_id ~ '^[0-9a-f]{64}$'),
 public_key bytea NOT NULL CHECK(octet_length(public_key)=32),
 nonce bytea NOT NULL CHECK(octet_length(nonce)=32),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT date_trunc('second',clock_timestamp())+interval '5 minutes',
 consumed_at timestamptz,
 UNIQUE(account_id,request_id),
 CHECK(expires_at <= created_at+interval '5 minutes')
);
ALTER TABLE screen_track.media_signing_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE screen_track.signing_key_challenges ENABLE ROW LEVEL SECURITY;
CREATE POLICY signing_keys_own ON screen_track.media_signing_keys FOR ALL TO screen_track_app
 USING(account_id=screen_track.actor_id()) WITH CHECK(account_id=screen_track.actor_id());
CREATE POLICY signing_keys_worker ON screen_track.media_signing_keys FOR SELECT TO screen_track_media_worker USING(true);
CREATE POLICY signing_challenges_own ON screen_track.signing_key_challenges FOR ALL TO screen_track_app
 USING(account_id=screen_track.actor_id()) WITH CHECK(account_id=screen_track.actor_id());
GRANT SELECT,INSERT ON screen_track.media_signing_keys TO screen_track_app;
GRANT UPDATE(revoked_at) ON screen_track.media_signing_keys TO screen_track_app;
GRANT SELECT ON screen_track.media_signing_keys TO screen_track_media_worker;
GRANT SELECT,INSERT,DELETE ON screen_track.signing_key_challenges TO screen_track_app;
GRANT UPDATE(consumed_at) ON screen_track.signing_key_challenges TO screen_track_app;
