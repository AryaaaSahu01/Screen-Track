-- Preserve the origin of recoverable storage faults and provide narrow manual
-- repair capabilities; existing lifecycle functions/migration checksums remain.
ALTER TABLE screen_track.media_uploads ADD COLUMN recovery_from text NOT NULL DEFAULT ''
 CHECK(recovery_from IN('','uploading','queued','ready'));
CREATE FUNCTION screen_track.media_operational_action(p_id uuid,p_generation bigint,p_action text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads; w uuid; result boolean; lim integer;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM screen_track.lock_workspace(w);
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_action='unavailable' AND u.state IN('ready','uploading','queued') THEN
  UPDATE screen_track.media_uploads SET state='unavailable',recovery_from=u.state,state_changed_at=clock_timestamp(),recovery_error='storage_incomplete' WHERE id=p_id;
  PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id);RETURN true;
 ELSIF p_action='restore_uploading' AND u.state='unavailable' AND u.recovery_from='uploading' AND screen_track.media_eligible(u.workspace_id,u.recording_id,u.account_id) THEN
  UPDATE screen_track.media_uploads SET state='uploading',recovery_from='',recovery_error='',state_changed_at=clock_timestamp() WHERE id=p_id;RETURN true;
 ELSIF p_action='restore_queue' AND u.state='unavailable' AND u.recovery_from='queued' AND u.repair_attempts<3 THEN
  UPDATE screen_track.media_uploads SET state='queued',recovery_from='',recovery_error='',state_changed_at=clock_timestamp(),repair_attempts=repair_attempts+1 WHERE id=p_id;RETURN true;
 ELSIF p_action='reset_repair' AND u.state='unavailable' THEN
  UPDATE screen_track.media_uploads SET repair_attempts=0 WHERE id=p_id;RETURN true;
 ELSIF p_action='reset_cleanup' AND u.cleanup_blocked AND u.state IN('ready','rejected','cancelled','deleting','deleted') THEN
  UPDATE screen_track.media_uploads SET cleanup_attempts=0,cleanup_blocked=false WHERE id=p_id;RETURN true;
 ELSIF p_action='begin_cleanup' AND u.state='deleted' THEN
  lim:=CASE WHEN p_code ~ '^[0-9]{1,2}$' THEN p_code::integer ELSE 8 END;
  IF lim<1 OR lim>32 THEN RETURN false; END IF;
  IF u.cleanup_attempts>=lim OR u.cleanup_blocked THEN UPDATE screen_track.media_uploads SET cleanup_blocked=true WHERE id=p_id;RETURN false;END IF;
  UPDATE screen_track.media_uploads SET cleanup_attempts=cleanup_attempts+1 WHERE id=p_id;RETURN true;
 ELSIF p_action='release_all' AND u.state='deleted' THEN
  UPDATE screen_track.media_uploads SET staging_reserved_bytes=0,storage_reserved_bytes=0 WHERE id=p_id;RETURN true;
 END IF;
 result:=screen_track.media_lifecycle_action(p_id,p_generation,p_action,p_code);
 IF result AND p_action='restore_ready' THEN UPDATE screen_track.media_uploads SET recovery_from='' WHERE id=p_id; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION screen_track.media_operational_action(uuid,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION screen_track.media_lifecycle_action(uuid,bigint,text,text) FROM screen_track_media_worker;
GRANT EXECUTE ON FUNCTION screen_track.media_operational_action(uuid,bigint,text,text) TO screen_track_media_worker;
