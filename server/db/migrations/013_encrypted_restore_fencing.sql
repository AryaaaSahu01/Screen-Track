-- Explicit NULL/missing descriptor rejection at the worker restore capability.
CREATE OR REPLACE FUNCTION screen_track.media_encrypted_action(p_id uuid,p_generation bigint,p_action text,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE u screen_track.media_uploads; w uuid; result boolean; signer screen_track.media_signing_keys; signed bigint;
BEGIN
 SELECT workspace_id INTO w FROM screen_track.media_uploads WHERE id=p_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM screen_track.lock_workspace(w);
 SELECT * INTO u FROM screen_track.media_uploads WHERE id=p_id AND generation=p_generation FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF u.representation='encrypted_v1' THEN
  IF p_action='publish' AND u.state='queued' THEN
   SELECT signed_generation INTO signed FROM screen_track.media_encryption WHERE upload_id=u.id;
   IF signed IS NULL OR signed<>u.generation THEN RETURN false; END IF;
   SELECT k.* INTO signer FROM screen_track.media_signing_keys k JOIN screen_track.media_encryption e ON e.signing_key_id=k.key_id
    WHERE e.upload_id=u.id AND k.account_id=u.account_id FOR SHARE OF k;
   IF NOT FOUND OR signer.revoked_at IS NOT NULL THEN
    UPDATE screen_track.media_uploads SET state='rejected',rejection_code='signing_key_revoked',state_changed_at=clock_timestamp() WHERE id=u.id;
    PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id); RETURN false;
   END IF;
  ELSIF p_action='reject' AND u.state='queued' AND p_code IN('invalid_signature','signing_key_revoked') THEN
   UPDATE screen_track.media_uploads SET state='rejected',rejection_code=p_code,state_changed_at=clock_timestamp() WHERE id=u.id;
   PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id); RETURN true;
  ELSIF p_action='restore_ready' AND (u.verification<>'ciphertext_signature' OR NOT EXISTS(
   SELECT 1 FROM screen_track.media_encryption e WHERE e.upload_id=u.id AND e.signed_generation=u.generation
  )) THEN
   RETURN false;
  END IF;
 END IF;
 result:=screen_track.media_operational_action(p_id,p_generation,p_action,p_code);
 IF result AND p_action='publish' THEN
  UPDATE screen_track.media_uploads SET verification=CASE representation WHEN 'encrypted_v1' THEN 'ciphertext_signature' ELSE 'ffprobe_metadata' END WHERE id=u.id AND state='ready';
 END IF;
 IF result THEN PERFORM screen_track.media_recompute_playable(u.workspace_id,u.recording_id); END IF;
 RETURN result;
END $$;
