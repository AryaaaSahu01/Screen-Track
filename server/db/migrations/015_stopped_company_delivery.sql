-- Distinct stopped admission: no historical capture ID or live lease is invented.
ALTER TABLE screen_track.recordings ALTER COLUMN capture_id DROP NOT NULL;
ALTER TABLE screen_track.recordings ADD COLUMN admission_kind text NOT NULL DEFAULT 'live'
 CHECK(admission_kind IN('live','stopped'));
ALTER TABLE screen_track.recordings ADD COLUMN client_started_at timestamptz;
ALTER TABLE screen_track.recordings ADD COLUMN client_stopped_at timestamptz;
ALTER TABLE screen_track.recordings ADD CONSTRAINT recording_capture_provenance CHECK(
 (admission_kind='live' AND capture_id IS NOT NULL AND client_started_at IS NULL AND client_stopped_at IS NULL)
 OR (admission_kind='stopped' AND capture_id IS NULL AND status='local_finalized' AND client_started_at IS NOT NULL
 AND client_stopped_at IS NOT NULL AND client_stopped_at>=client_started_at AND media_protection='encrypted_v1'));

CREATE TABLE screen_track.stopped_admissions(
 account_id uuid NOT NULL REFERENCES screen_track.accounts(id), request_id uuid NOT NULL,
 workspace_id uuid NOT NULL,recording_id uuid NOT NULL,fingerprint text NOT NULL CHECK(length(fingerprint)=64),
 PRIMARY KEY(account_id,request_id), UNIQUE(workspace_id,recording_id),
 FOREIGN KEY(workspace_id,recording_id,account_id) REFERENCES screen_track.recordings(workspace_id,id,account_id)
);
ALTER TABLE screen_track.stopped_admissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_stopped_admission ON screen_track.stopped_admissions TO screen_track_app
 USING(account_id=screen_track.actor_id() AND screen_track.role_here(workspace_id) IS NOT NULL)
 WITH CHECK(account_id=screen_track.actor_id() AND screen_track.active_business(workspace_id));
GRANT SELECT,INSERT ON screen_track.stopped_admissions TO screen_track_app;

-- Bind the actual session hash transaction-locally, not a caller's MFA boolean.
CREATE OR REPLACE FUNCTION screen_track.bind_session(p_token bytea)
 RETURNS TABLE(id uuid,email text,display_name text,elevated boolean)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;actor_email text;actor_name text;step_up boolean;
BEGIN
 SELECT a.id,a.email,a.display_name,coalesce(s.elevated_until>clock_timestamp(),false)
 INTO actor,actor_email,actor_name,step_up
 FROM screen_track.sessions s JOIN screen_track.accounts a ON a.id=s.account_id
 WHERE s.token_hash=p_token AND s.expires_at>clock_timestamp() AND a.disabled_at IS NULL FOR SHARE OF s,a;
 PERFORM set_config('screen_track.actor',coalesce(actor::text,''),true);
 PERFORM set_config('screen_track.workspace','',true);
 PERFORM set_config('screen_track.session_hash',CASE WHEN actor IS NULL THEN '' ELSE encode(p_token,'hex') END,true);
 IF actor IS NOT NULL THEN RETURN QUERY SELECT actor,actor_email,actor_name,step_up;END IF;
END $$;

CREATE FUNCTION screen_track.session_elevated() RETURNS boolean
 LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM screen_track.sessions s JOIN screen_track.accounts a ON a.id=s.account_id
 WHERE encode(s.token_hash,'hex')=current_setting('screen_track.session_hash',true)
 AND a.id=screen_track.actor_id() AND a.disabled_at IS NULL
 AND s.expires_at>clock_timestamp() AND s.elevated_until>clock_timestamp())
$$;
REVOKE ALL ON FUNCTION screen_track.session_elevated() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.session_elevated() TO screen_track_app;

CREATE OR REPLACE FUNCTION screen_track.media_delete(p_id uuid,p_generation bigint)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads;w uuid;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false;END IF;
 PERFORM screen_track.lock_workspace(w);
 IF screen_track.role_here(w) IS DISTINCT FROM 'owner' OR NOT screen_track.session_elevated() THEN RETURN false;END IF;
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND OR u.state IN('deleting','deleted') THEN RETURN false;END IF;
 UPDATE screen_track.media_uploads SET state='deleting',generation=generation+1,state_changed_at=clock_timestamp(),
 cleanup_attempts=0,cleanup_blocked=false,repair_attempts=0,recovery_error='' WHERE id=p_id;
 PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id);RETURN true;
END $$;
