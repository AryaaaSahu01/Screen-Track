\set ON_ERROR_STOP on
-- Explicit first initialization only; never rotate an existing runtime password.
\getenv worker_password PILOT_WORKER_PASSWORD
SELECT NOT rolcanlogin AS needs_login FROM pg_roles WHERE rolname='screen_track_media_worker' AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole \gset
\if :needs_login
ALTER ROLE screen_track_media_worker LOGIN PASSWORD :'worker_password';
\endif
