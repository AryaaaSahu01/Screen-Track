\set ON_ERROR_STOP on
\getenv worker_password SCREEN_TRACK_WORKER_PASSWORD
SELECT current_database() AS app_db \gset
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='screen_track_media_worker' AND
  (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) THEN
  RAISE EXCEPTION 'media worker has unsafe role attributes';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='screen_track_media_worker') AND
  (pg_has_role('screen_track_media_worker','screen_track_owner','MEMBER') OR pg_has_role('screen_track_media_worker','screen_track_app','MEMBER')) THEN
  RAISE EXCEPTION 'media worker must not inherit the migration owner or API role';
 END IF;
END $$;
SELECT format('CREATE ROLE screen_track_media_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'worker_password')
WHERE NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='screen_track_media_worker') \gexec
SELECT format('ALTER ROLE screen_track_media_worker LOGIN PASSWORD %L', :'worker_password')
WHERE EXISTS(SELECT 1 FROM pg_roles WHERE rolname='screen_track_media_worker' AND NOT rolcanlogin) \gexec
GRANT CONNECT ON DATABASE :"app_db" TO screen_track_media_worker;
-- An existing login/password is intentionally preserved. Rotate explicitly, outside this script.
