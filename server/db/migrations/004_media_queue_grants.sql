-- River OSS v0.51.2 main migrations1..8 are applied transactionally before this file.
GRANT USAGE ON SCHEMA screen_track_jobs TO screen_track_app,screen_track_media_worker;
GRANT SELECT,INSERT ON screen_track_jobs.river_job TO screen_track_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA screen_track_jobs TO screen_track_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA screen_track_jobs TO screen_track_media_worker;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA screen_track_jobs TO screen_track_media_worker;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA screen_track_jobs FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA screen_track_jobs TO screen_track_app,screen_track_media_worker;
