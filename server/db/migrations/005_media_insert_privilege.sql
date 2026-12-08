-- River OSS0.51.2's insertion query has a no-op ON CONFLICT UPDATE(kind).
-- Permit only that column, not API mutation of job state/arguments/ownership.
GRANT UPDATE(kind) ON screen_track_jobs.river_job TO screen_track_app;
