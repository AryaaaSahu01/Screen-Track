-- Separate artifact state and byte reservations; recording time/status stay unchanged.
ALTER TABLE screen_track.recordings ADD COLUMN cloud_playable boolean NOT NULL DEFAULT false;

CREATE TABLE screen_track.media_uploads (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL,
    recording_id uuid NOT NULL,
    account_id uuid NOT NULL,
    request_id uuid NOT NULL,
    artifact text NOT NULL CHECK (artifact IN ('fast', 'screenshots')),
    content_type text NOT NULL CHECK (content_type IN ('video/mp4', 'video/webm')),
    total_bytes bigint NOT NULL CHECK (total_bytes > 0 AND total_bytes <= 1073741824),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    manifest_width integer NOT NULL CHECK (manifest_width > 0 AND manifest_width <= 7680),
    manifest_height integer NOT NULL CHECK (manifest_height > 0 AND manifest_height <= 4320),
    manifest_duration_ms bigint NOT NULL CHECK (manifest_duration_ms > 0 AND manifest_duration_ms <= 86400000),
    chunk_bytes bigint NOT NULL CHECK (chunk_bytes BETWEEN 1024 AND 8388608),
    received_bytes bigint NOT NULL DEFAULT 0 CHECK (received_bytes >= 0 AND received_bytes <= total_bytes),
    state text NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading','queued','ready','rejected','cancelled')),
    generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
    staging_reserved_bytes bigint NOT NULL CHECK (staging_reserved_bytes >= 0),
    storage_reserved_bytes bigint NOT NULL CHECK (storage_reserved_bytes >= 0),
    rejection_code text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    UNIQUE (account_id, request_id),
    FOREIGN KEY (workspace_id, recording_id, account_id) REFERENCES screen_track.recordings(workspace_id,id,account_id),
    CHECK (manifest_width::bigint * manifest_height <= 33177600),
    CHECK (total_bytes <= chunk_bytes * 4096)
);
CREATE UNIQUE INDEX media_current_artifact ON screen_track.media_uploads(workspace_id,recording_id,artifact)
    WHERE state IN ('uploading','queued','ready');
CREATE INDEX media_cleanup_pending ON screen_track.media_uploads(state) WHERE staging_reserved_bytes > 0;

CREATE TABLE screen_track.media_chunks (
    upload_id uuid NOT NULL REFERENCES screen_track.media_uploads(id),
    byte_offset bigint NOT NULL CHECK (byte_offset >= 0),
    length_bytes bigint NOT NULL CHECK (length_bytes BETWEEN 1 AND 8388608),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    request_id uuid NOT NULL,
    committed boolean NOT NULL DEFAULT false,
    PRIMARY KEY(upload_id,byte_offset),
    UNIQUE(upload_id,request_id)
);
CREATE TABLE screen_track.media_requests (
    account_id uuid NOT NULL,
    request_id uuid NOT NULL,
    upload_id uuid NOT NULL REFERENCES screen_track.media_uploads(id),
    operation text NOT NULL CHECK (operation IN ('create','chunk','complete','cancel')),
    byte_offset bigint NOT NULL DEFAULT 0,
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    generation bigint NOT NULL CHECK (generation > 0),
    PRIMARY KEY(account_id,request_id),
    UNIQUE(upload_id,operation,byte_offset)
);
CREATE TABLE screen_track.media_budget (id boolean PRIMARY KEY DEFAULT true CHECK(id));
INSERT INTO screen_track.media_budget DEFAULT VALUES;
CREATE TABLE screen_track.media_worker_heartbeats (
    id uuid PRIMARY KEY,
    seen_at timestamptz NOT NULL
);

CREATE FUNCTION screen_track.media_eligible(p_workspace uuid, p_recording uuid, p_account uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT 1 FROM screen_track.recordings r
  JOIN screen_track.workspaces w ON w.id=r.workspace_id
  JOIN screen_track.memberships m ON m.workspace_id=w.id AND m.account_id=r.account_id
  JOIN screen_track.accounts a ON a.id=r.account_id
  WHERE r.workspace_id=p_workspace AND r.id=p_recording AND r.account_id=p_account
   AND r.status='local_finalized' AND w.kind='business' AND w.archived_at IS NULL
   AND m.active AND a.disabled_at IS NULL
 )
$$;
CREATE FUNCTION screen_track.media_reservations()
RETURNS TABLE(staging_bytes bigint, storage_bytes bigint, global_open bigint, account_open bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(sum(staging_reserved_bytes),0)::bigint,
        coalesce(sum(storage_reserved_bytes),0)::bigint,
        count(*) FILTER(WHERE state IN ('uploading','queued')),
        count(*) FILTER(WHERE state IN ('uploading','queued') AND account_id=screen_track.actor_id())
 FROM screen_track.media_uploads WHERE screen_track.actor_id() IS NOT NULL
$$;

ALTER TABLE screen_track.media_uploads ENABLE ROW LEVEL SECURITY;
CREATE POLICY media_read ON screen_track.media_uploads FOR SELECT TO screen_track_app
 USING (EXISTS(SELECT 1 FROM screen_track.recordings r WHERE r.workspace_id=media_uploads.workspace_id AND r.id=media_uploads.recording_id));
CREATE POLICY media_insert ON screen_track.media_uploads FOR INSERT TO screen_track_app
 WITH CHECK (account_id=screen_track.actor_id() AND screen_track.role_here(workspace_id) IS NOT NULL
  AND screen_track.media_eligible(workspace_id,recording_id,account_id) AND state='uploading');
CREATE POLICY media_update ON screen_track.media_uploads FOR UPDATE TO screen_track_app
 USING(account_id=screen_track.actor_id() AND screen_track.role_here(workspace_id) IS NOT NULL)
 WITH CHECK(account_id=screen_track.actor_id() AND screen_track.role_here(workspace_id) IS NOT NULL AND state<>'ready');
CREATE POLICY media_worker_read ON screen_track.media_uploads FOR SELECT TO screen_track_media_worker USING(true);
ALTER TABLE screen_track.media_chunks ENABLE ROW LEVEL SECURITY;
CREATE POLICY chunk_read ON screen_track.media_chunks FOR SELECT TO screen_track_app
 USING(EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id AND u.account_id=screen_track.actor_id()));
CREATE POLICY chunk_insert ON screen_track.media_chunks FOR INSERT TO screen_track_app
 WITH CHECK(EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id AND u.account_id=screen_track.actor_id() AND u.state='uploading'));
CREATE POLICY chunk_update ON screen_track.media_chunks FOR UPDATE TO screen_track_app
 USING(EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id AND u.account_id=screen_track.actor_id() AND u.state='uploading'));
CREATE POLICY chunk_worker_read ON screen_track.media_chunks FOR SELECT TO screen_track_media_worker USING(true);
ALTER TABLE screen_track.media_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_media_requests ON screen_track.media_requests FOR ALL TO screen_track_app
 USING(account_id=screen_track.actor_id()) WITH CHECK(account_id=screen_track.actor_id() AND EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id AND u.account_id=screen_track.actor_id()));
ALTER TABLE screen_track.media_worker_heartbeats ENABLE ROW LEVEL SECURITY;
CREATE POLICY media_heartbeat_read ON screen_track.media_worker_heartbeats FOR SELECT TO screen_track_app USING(true);
CREATE POLICY media_heartbeat_worker ON screen_track.media_worker_heartbeats FOR ALL TO screen_track_media_worker USING(true) WITH CHECK(true);

GRANT SELECT,INSERT ON screen_track.media_uploads TO screen_track_app;
GRANT UPDATE(received_bytes,state,generation,rejection_code) ON screen_track.media_uploads TO screen_track_app;
GRANT SELECT,INSERT ON screen_track.media_chunks TO screen_track_app;
GRANT UPDATE(committed) ON screen_track.media_chunks TO screen_track_app;
GRANT SELECT,INSERT ON screen_track.media_requests TO screen_track_app;
GRANT SELECT,UPDATE(id) ON screen_track.media_budget TO screen_track_app;
GRANT SELECT ON screen_track.media_worker_heartbeats TO screen_track_app;
GRANT SELECT ON screen_track.media_uploads,screen_track.media_chunks,screen_track.schema_migrations TO screen_track_media_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON screen_track.media_worker_heartbeats TO screen_track_media_worker;
GRANT USAGE ON SCHEMA screen_track TO screen_track_media_worker;

-- Only this narrow worker capability can publish/reject/expire/release reservations.
CREATE FUNCTION screen_track.media_worker_action(p_id uuid,p_generation bigint,p_action text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads; w uuid; ready boolean;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM screen_track.lock_workspace(w);
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_action='publish' AND u.state='queued' THEN
  IF NOT screen_track.media_eligible(u.workspace_id,u.recording_id,u.account_id) THEN
   UPDATE screen_track.media_uploads SET state='rejected',rejection_code='recording_ineligible' WHERE id=p_id;
   RETURN false;
  END IF;
  UPDATE screen_track.media_uploads SET state='ready',rejection_code='' WHERE id=p_id;
  SELECT (r.mode='fast' AND EXISTS(SELECT 1 FROM screen_track.media_uploads m WHERE m.workspace_id=r.workspace_id AND m.recording_id=r.id AND m.artifact='fast' AND m.state='ready'))
   OR (r.mode='screenshots' AND EXISTS(SELECT 1 FROM screen_track.media_uploads m WHERE m.workspace_id=r.workspace_id AND m.recording_id=r.id AND m.artifact='screenshots' AND m.state='ready'))
   OR (r.mode='both' AND (SELECT count(*) FROM screen_track.media_uploads m WHERE m.workspace_id=r.workspace_id AND m.recording_id=r.id AND m.state='ready')=2)
  INTO ready FROM screen_track.recordings r WHERE r.workspace_id=u.workspace_id AND r.id=u.recording_id AND r.status='local_finalized';
  UPDATE screen_track.recordings SET cloud_playable=coalesce(ready,false) WHERE workspace_id=u.workspace_id AND id=u.recording_id;
  RETURN true;
 ELSIF p_action='reject' AND u.state='queued' AND p_code IN ('invalid_media','checksum_mismatch','validation_failed') THEN
  UPDATE screen_track.media_uploads SET state='rejected',rejection_code=p_code WHERE id=p_id;
  RETURN true;
 ELSIF p_action='expire' AND u.state='uploading' AND u.expires_at <= clock_timestamp() THEN
  UPDATE screen_track.media_uploads SET state='cancelled',generation=generation+1,rejection_code='upload_expired' WHERE id=p_id;
  RETURN true;
 ELSIF p_action='release_stage' AND u.state='ready' THEN
  UPDATE screen_track.media_uploads SET staging_reserved_bytes=0 WHERE id=p_id;
  RETURN true;
 ELSIF p_action='release_all' AND u.state IN ('cancelled','rejected') THEN
  UPDATE screen_track.media_uploads SET staging_reserved_bytes=0,storage_reserved_bytes=0 WHERE id=p_id;
  RETURN true;
 END IF;
 RETURN false;
END
$$;
REVOKE EXECUTE ON FUNCTION screen_track.media_eligible(uuid,uuid,uuid),screen_track.media_reservations(),screen_track.media_worker_action(uuid,bigint,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.media_eligible(uuid,uuid,uuid),screen_track.media_reservations() TO screen_track_app;
GRANT EXECUTE ON FUNCTION screen_track.media_worker_action(uuid,bigint,text,text),screen_track.lock_workspace(uuid) TO screen_track_media_worker;

CREATE SCHEMA screen_track_jobs;
REVOKE ALL ON SCHEMA screen_track_jobs FROM PUBLIC;
