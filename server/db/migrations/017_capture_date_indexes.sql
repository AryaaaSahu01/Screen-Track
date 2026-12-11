-- Display/calendar capture dates are separate from the unchanged started_at
-- quota indexes. Keep cursor/date reads indexed for both live and stopped rows.
CREATE INDEX recording_capture_page_idx ON screen_track.recordings
 (workspace_id,(coalesce(client_started_at,started_at)) DESC,id DESC);
CREATE INDEX recording_capture_subject_idx ON screen_track.recordings
 (workspace_id,account_id,(coalesce(client_started_at,started_at)) DESC,id DESC);
