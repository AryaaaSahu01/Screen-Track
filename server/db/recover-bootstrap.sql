\set ON_ERROR_STOP on
\getenv owner_password SCREEN_TRACK_OWNER_PASSWORD
\getenv app_password SCREEN_TRACK_APP_PASSWORD
SELECT current_database() AS app_db \gset

-- Refuse unsafe existing roles rather than changing their attributes or memberships.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles
        WHERE rolname IN ('screen_track_owner', 'screen_track_app')
          AND (NOT rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole
               OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'Existing Screen-Track roles require administrator review';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members
        WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'screen_track_app')) THEN
        RAISE EXCEPTION 'Runtime role memberships require administrator review';
    END IF;
END $$;

SELECT format('CREATE ROLE screen_track_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'screen_track_owner') \gexec
SELECT format('CREATE ROLE screen_track_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'screen_track_app') \gexec

REVOKE CONNECT, TEMPORARY ON DATABASE :"app_db" FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"app_db" TO screen_track_owner;
GRANT CONNECT ON DATABASE :"app_db" TO screen_track_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
