-- Lifecycle state is independent of recording time and the append-only audit.
ALTER TABLE screen_track.media_uploads DROP CONSTRAINT media_uploads_state_check;
ALTER TABLE screen_track.media_uploads ADD CONSTRAINT media_uploads_state_check CHECK(state IN
 ('uploading','queued','ready','rejected','cancelled','deleting','deleted','unavailable'));
ALTER TABLE screen_track.media_uploads
 ADD COLUMN state_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ADD COLUMN validated_once boolean NOT NULL DEFAULT false,
 ADD COLUMN cleanup_attempts integer NOT NULL DEFAULT 0 CHECK(cleanup_attempts BETWEEN 0 AND 32),
 ADD COLUMN cleanup_blocked boolean NOT NULL DEFAULT false,
 ADD COLUMN repair_attempts integer NOT NULL DEFAULT 0 CHECK(repair_attempts BETWEEN 0 AND 8),
 ADD COLUMN recovery_error text NOT NULL DEFAULT '';
UPDATE screen_track.media_uploads SET validated_once=true WHERE state='ready';
DROP INDEX screen_track.media_current_artifact;
CREATE UNIQUE INDEX media_current_artifact ON screen_track.media_uploads(workspace_id,recording_id,artifact)
 WHERE state IN('uploading','queued','ready','unavailable','deleting');
ALTER TABLE screen_track.media_requests DROP CONSTRAINT media_requests_operation_check;
ALTER TABLE screen_track.media_requests ADD CONSTRAINT media_requests_operation_check
 CHECK(operation IN('create','chunk','complete','cancel','delete'));
DROP POLICY own_media_requests ON screen_track.media_requests;
CREATE POLICY own_media_requests ON screen_track.media_requests FOR ALL TO screen_track_app
 USING(account_id=screen_track.actor_id()) WITH CHECK(account_id=screen_track.actor_id() AND EXISTS(
 SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id AND
 (u.account_id=screen_track.actor_id() OR (operation='delete' AND screen_track.role_here(u.workspace_id)='owner'))));
GRANT UPDATE(state_changed_at) ON screen_track.media_uploads TO screen_track_app;

CREATE TABLE screen_track.media_store_identity(id boolean PRIMARY KEY DEFAULT true CHECK(id),storage_id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO screen_track.media_store_identity DEFAULT VALUES;
GRANT SELECT ON screen_track.media_store_identity TO screen_track_app,screen_track_media_worker;
CREATE TABLE screen_track.media_orphans(id uuid PRIMARY KEY,first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp());
GRANT SELECT,INSERT,UPDATE,DELETE ON screen_track.media_orphans TO screen_track_media_worker;

CREATE FUNCTION screen_track.media_recompute_playable(p_workspace uuid,p_recording uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE screen_track.recordings r SET cloud_playable=(
  (r.mode='fast' AND EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.workspace_id=r.workspace_id AND u.recording_id=r.id AND u.artifact='fast' AND u.state='ready'))
  OR (r.mode='screenshots' AND EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.workspace_id=r.workspace_id AND u.recording_id=r.id AND u.artifact='screenshots' AND u.state='ready'))
  OR (r.mode='both' AND (SELECT count(*) FROM screen_track.media_uploads u WHERE u.workspace_id=r.workspace_id AND u.recording_id=r.id AND u.state='ready')=2))
 WHERE r.workspace_id=p_workspace AND r.id=p_recording
$$;
REVOKE ALL ON FUNCTION screen_track.media_recompute_playable(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION screen_track.media_delete(p_id uuid,p_generation bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads; w uuid;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM screen_track.lock_workspace(w);
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND OR u.state IN('deleting','deleted') THEN RETURN false; END IF;
 IF screen_track.role_here(w) IS NULL OR NOT (screen_track.role_here(w)='owner' OR u.account_id=screen_track.actor_id()) THEN RETURN false; END IF;
 UPDATE screen_track.media_uploads SET state='deleting',generation=generation+1,state_changed_at=clock_timestamp(),
 cleanup_attempts=0,cleanup_blocked=false,repair_attempts=0,recovery_error='' WHERE id=p_id;
 PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION screen_track.media_delete(uuid,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.media_delete(uuid,bigint) TO screen_track_app;

REVOKE ALL ON FUNCTION screen_track.media_worker_action(uuid,bigint,text,text) FROM screen_track_media_worker;
CREATE FUNCTION screen_track.media_lifecycle_action(p_id uuid,p_generation bigint,p_action text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads; w uuid; result boolean; lim integer; off bigint;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM screen_track.lock_workspace(w);
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_action='release_all' AND u.state='deleting' THEN
  UPDATE screen_track.media_uploads SET state='deleted',state_changed_at=clock_timestamp(),staging_reserved_bytes=0,storage_reserved_bytes=0 WHERE id=p_id;
  RETURN true;
 END IF;
 IF u.state IN('deleting','deleted') AND p_action<>'begin_cleanup' THEN RETURN false; END IF;
 IF p_action='begin_cleanup' THEN
  IF u.state NOT IN('ready','cancelled','rejected','deleting') THEN RETURN false; END IF;
  lim:=CASE WHEN p_code ~ '^[0-9]{1,2}$' THEN p_code::integer ELSE 8 END;
  IF lim<1 OR lim>32 THEN RETURN false; END IF;
  IF u.cleanup_attempts>=lim OR u.cleanup_blocked THEN
   UPDATE screen_track.media_uploads SET cleanup_blocked=true WHERE id=p_id;RETURN false;
  END IF;
  UPDATE screen_track.media_uploads SET cleanup_attempts=cleanup_attempts+1 WHERE id=p_id;RETURN true;
 ELSIF p_action='reset_cleanup' AND u.cleanup_blocked THEN
  UPDATE screen_track.media_uploads SET cleanup_attempts=0,cleanup_blocked=false WHERE id=p_id;RETURN true;
 ELSIF p_action='unavailable' AND u.state IN('ready','uploading','queued') THEN
  UPDATE screen_track.media_uploads SET state='unavailable',state_changed_at=clock_timestamp(),recovery_error='storage_incomplete' WHERE id=p_id;
  PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id);RETURN true;
 ELSIF p_action='restore_ready' AND u.state='unavailable' AND u.validated_once THEN
  UPDATE screen_track.media_uploads SET state='ready',state_changed_at=clock_timestamp(),recovery_error='' WHERE id=p_id;
  PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id);RETURN true;
 ELSIF p_action='recover_job' AND u.state='queued' AND u.repair_attempts<3 THEN
  UPDATE screen_track.media_uploads SET repair_attempts=repair_attempts+1 WHERE id=p_id;RETURN true;
 ELSIF p_action='recover_chunk' AND u.state='uploading' AND p_code ~ '^[0-9]{1,12}$' THEN
  off:=p_code::bigint;
  IF off<>u.received_bytes OR NOT screen_track.media_eligible(u.workspace_id,u.recording_id,u.account_id) THEN RETURN false; END IF;
  UPDATE screen_track.media_chunks SET committed=true WHERE upload_id=p_id AND byte_offset=off AND NOT committed;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE screen_track.media_uploads SET received_bytes=received_bytes+(SELECT length_bytes FROM screen_track.media_chunks WHERE upload_id=p_id AND byte_offset=off) WHERE id=p_id;
  RETURN true;
 END IF;
 result:=screen_track.media_worker_action(p_id,p_generation,p_action,p_code);
 UPDATE screen_track.media_uploads SET state_changed_at=clock_timestamp(),validated_once=validated_once OR state='ready'
 WHERE id=p_id AND (state<>u.state OR generation<>u.generation);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION screen_track.media_lifecycle_action(uuid,bigint,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.media_lifecycle_action(uuid,bigint,text,text) TO screen_track_media_worker;
