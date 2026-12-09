-- A key SELECT policy must not recurse through an encryption INSERT policy.
-- Return public verification identity only after the same scoped recording
-- visibility decision. Worker already has public-key SELECT, never private keys.
DROP POLICY signing_keys_visible_artifact ON screen_track.media_signing_keys;
CREATE FUNCTION screen_track.media_signer_identity(p_upload uuid)
RETURNS TABLE(public_key bytea,revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT k.public_key,k.revoked_at
 FROM screen_track.media_encryption e
 JOIN screen_track.media_uploads u ON u.id=e.upload_id
 JOIN screen_track.recordings r ON r.workspace_id=u.workspace_id AND r.id=u.recording_id
 JOIN screen_track.media_signing_keys k ON k.key_id=e.signing_key_id AND k.account_id=e.account_id
 WHERE e.upload_id=p_upload AND (
  session_user='screen_track_media_worker'
  OR (screen_track.role_here(r.workspace_id) IS NOT NULL AND r.account_id=screen_track.actor_id())
  OR (r.status='local_finalized' AND (
   screen_track.role_here(r.workspace_id)='owner'
   OR (screen_track.role_here(r.workspace_id)='reviewer' AND EXISTS(
    SELECT 1 FROM screen_track.reviewer_assignments ra WHERE ra.workspace_id=r.workspace_id AND ra.subject_id=r.account_id AND ra.reviewer_id=screen_track.actor_id()
   ))
  ))
 )
$$;
REVOKE ALL ON FUNCTION screen_track.media_signer_identity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.media_signer_identity(uuid) TO screen_track_app,screen_track_media_worker;
