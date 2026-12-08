-- Distinguish first initialization from an accidentally empty replacement mount.
ALTER TABLE screen_track.media_store_identity ADD COLUMN initialized boolean NOT NULL DEFAULT false;
UPDATE screen_track.media_store_identity SET initialized=EXISTS(SELECT 1 FROM screen_track.media_uploads WHERE storage_reserved_bytes>0 OR staging_reserved_bytes>0);
CREATE FUNCTION screen_track.media_initialize_store(p_storage uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE screen_track.media_store_identity SET initialized=true WHERE id=true AND storage_id=p_storage;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION screen_track.media_initialize_store(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION screen_track.media_initialize_store(uuid) TO screen_track_app,screen_track_media_worker;
