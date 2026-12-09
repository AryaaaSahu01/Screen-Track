-- Existing assets stay legacy. Only newly created recordings default encrypted.
ALTER TABLE screen_track.recordings ADD COLUMN media_protection text NOT NULL DEFAULT 'legacy_plaintext'
 CHECK(media_protection IN('legacy_plaintext','encrypted_v1'));
ALTER TABLE screen_track.recordings ALTER COLUMN media_protection SET DEFAULT 'encrypted_v1';
ALTER TABLE screen_track.recordings ADD COLUMN cloud_available boolean NOT NULL DEFAULT false;
UPDATE screen_track.recordings SET cloud_available=cloud_playable;

ALTER TABLE screen_track.media_uploads
 ADD COLUMN representation text NOT NULL DEFAULT 'plaintext' CHECK(representation IN('plaintext','encrypted_v1')),
 ADD COLUMN verification text NOT NULL DEFAULT 'pending' CHECK(verification IN('pending','ffprobe_metadata','ciphertext_signature')),
 ADD CONSTRAINT media_upload_account UNIQUE(id,account_id);
UPDATE screen_track.media_uploads SET verification='ffprobe_metadata' WHERE validated_once;
ALTER TABLE screen_track.media_uploads DROP CONSTRAINT media_uploads_content_type_check;
ALTER TABLE screen_track.media_uploads DROP CONSTRAINT media_uploads_manifest_width_check;
ALTER TABLE screen_track.media_uploads DROP CONSTRAINT media_uploads_manifest_height_check;
ALTER TABLE screen_track.media_uploads DROP CONSTRAINT media_uploads_manifest_duration_ms_check;
ALTER TABLE screen_track.media_uploads ADD CONSTRAINT media_representation_manifest CHECK(
 (representation='plaintext' AND content_type IN('video/mp4','video/webm')
  AND manifest_width BETWEEN 1 AND 7680 AND manifest_height BETWEEN 1 AND 4320 AND manifest_duration_ms BETWEEN 1 AND 86400000
  AND verification IN('pending','ffprobe_metadata'))
 OR (representation='encrypted_v1' AND content_type='application/vnd.screen-track.encrypted'
  AND total_bytes>=17 AND manifest_width=0 AND manifest_height=0 AND manifest_duration_ms=0
  AND verification IN('pending','ciphertext_signature'))
);
CREATE POLICY media_protection_insert ON screen_track.media_uploads AS RESTRICTIVE FOR INSERT TO screen_track_app
 WITH CHECK(EXISTS(SELECT 1 FROM screen_track.recordings r WHERE r.workspace_id=media_uploads.workspace_id AND r.id=media_uploads.recording_id
  AND ((r.media_protection='legacy_plaintext' AND representation='plaintext') OR (r.media_protection='encrypted_v1' AND representation='encrypted_v1'))));

CREATE TABLE screen_track.media_encryption (
 upload_id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 signing_key_id text NOT NULL,
 signed_generation bigint NOT NULL CHECK(signed_generation=1),
 descriptor jsonb NOT NULL CHECK(jsonb_typeof(descriptor)='object' AND octet_length(descriptor::text)<=24576),
 FOREIGN KEY(upload_id,account_id) REFERENCES screen_track.media_uploads(id,account_id),
 FOREIGN KEY(account_id,signing_key_id) REFERENCES screen_track.media_signing_keys(account_id,key_id)
);
ALTER TABLE screen_track.media_encryption ENABLE ROW LEVEL SECURITY;
CREATE POLICY encrypted_media_read ON screen_track.media_encryption FOR SELECT TO screen_track_app
 USING(EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.id=upload_id));
CREATE POLICY encrypted_media_insert ON screen_track.media_encryption FOR INSERT TO screen_track_app
 WITH CHECK(account_id=screen_track.actor_id() AND EXISTS(SELECT 1 FROM screen_track.media_uploads u
  WHERE u.id=upload_id AND u.account_id=screen_track.actor_id() AND u.representation='encrypted_v1' AND u.state='uploading' AND u.generation=signed_generation)
 AND EXISTS(SELECT 1 FROM screen_track.media_signing_keys k WHERE k.key_id=signing_key_id AND k.account_id=screen_track.actor_id() AND k.revoked_at IS NULL));
CREATE POLICY encrypted_media_worker ON screen_track.media_encryption FOR SELECT TO screen_track_media_worker USING(true);
GRANT SELECT,INSERT ON screen_track.media_encryption TO screen_track_app;
GRANT SELECT ON screen_track.media_encryption TO screen_track_media_worker;
-- Public verification identity may accompany a visible artifact; this grants no key envelope/decryption authority.
CREATE POLICY signing_keys_visible_artifact ON screen_track.media_signing_keys FOR SELECT TO screen_track_app
 USING(EXISTS(SELECT 1 FROM screen_track.media_encryption e JOIN screen_track.media_uploads u ON u.id=e.upload_id WHERE e.signing_key_id=key_id));

CREATE OR REPLACE FUNCTION screen_track.media_recompute_playable(p_workspace uuid,p_recording uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE screen_track.recordings r SET
 cloud_available=NOT EXISTS(SELECT 1 FROM unnest(CASE r.mode WHEN 'both' THEN ARRAY['fast','screenshots'] ELSE ARRAY[r.mode] END) required(artifact)
  WHERE NOT EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.workspace_id=r.workspace_id AND u.recording_id=r.id AND u.artifact=required.artifact AND u.state='ready')),
 cloud_playable=NOT EXISTS(SELECT 1 FROM unnest(CASE r.mode WHEN 'both' THEN ARRAY['fast','screenshots'] ELSE ARRAY[r.mode] END) required(artifact)
  WHERE NOT EXISTS(SELECT 1 FROM screen_track.media_uploads u WHERE u.workspace_id=r.workspace_id AND u.recording_id=r.id AND u.artifact=required.artifact AND u.state='ready' AND u.representation='plaintext' AND u.verification='ffprobe_metadata'))
 WHERE r.workspace_id=p_workspace AND r.id=p_recording
$$;
-- Generation/tombstones, workspace eligibility and old lifecycle capabilities remain authoritative.
CREATE FUNCTION screen_track.media_encrypted_action(p_id uuid,p_generation bigint,p_action text,p_code text)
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
  ELSIF p_action='restore_ready' AND (u.verification<>'ciphertext_signature' OR u.generation<>(SELECT signed_generation FROM screen_track.media_encryption WHERE upload_id=u.id)) THEN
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
REVOKE ALL ON FUNCTION screen_track.media_encrypted_action(uuid,bigint,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION screen_track.media_operational_action(uuid,bigint,text,text) FROM screen_track_media_worker;
GRANT EXECUTE ON FUNCTION screen_track.media_encrypted_action(uuid,bigint,text,text) TO screen_track_media_worker;
