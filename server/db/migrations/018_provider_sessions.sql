-- Bind new Go sessions to verified provider generations. Existing unbound
-- authentication cookies expire once; accounts, media and device keys are retained.
ALTER TABLE screen_track.sessions ADD COLUMN provider_client text;
ALTER TABLE screen_track.sessions ADD COLUMN provider_sid text;
ALTER TABLE screen_track.sessions ADD COLUMN provider_issued_at timestamptz;
DELETE FROM screen_track.sessions;
ALTER TABLE screen_track.sessions ALTER COLUMN provider_client SET NOT NULL;
ALTER TABLE screen_track.sessions ALTER COLUMN provider_sid SET NOT NULL;
ALTER TABLE screen_track.sessions ALTER COLUMN provider_issued_at SET NOT NULL;
ALTER TABLE screen_track.sessions ADD CONSTRAINT provider_session_bounds CHECK (
 length(provider_client) BETWEEN 1 AND 255 AND length(provider_sid) BETWEEN 1 AND 255);
CREATE INDEX sessions_provider_idx ON screen_track.sessions(provider_client,provider_sid,provider_issued_at);

CREATE TABLE screen_track.provider_logout_replays (
 issuer text NOT NULL CHECK(length(issuer) BETWEEN 1 AND 512),
 client_id text NOT NULL CHECK(length(client_id) BETWEEN 1 AND 255),
 jti_hash bytea NOT NULL CHECK(octet_length(jti_hash)=32),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(issuer,client_id,jti_hash)
);
CREATE INDEX provider_logout_replays_expiry ON screen_track.provider_logout_replays(expires_at);
CREATE TABLE screen_track.provider_logout_fences (
 issuer text NOT NULL CHECK(length(issuer) BETWEEN 1 AND 512),
 client_id text NOT NULL CHECK(length(client_id) BETWEEN 1 AND 255),
 kind text NOT NULL CHECK(kind IN ('sid','sub')),
 target text NOT NULL CHECK(length(target) BETWEEN 1 AND 255),
 subject text NOT NULL CHECK(length(subject)<=255),
 issued_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(issuer,client_id,kind,target,subject)
);
CREATE INDEX provider_logout_fences_expiry ON screen_track.provider_logout_fences(expires_at);
REVOKE ALL ON screen_track.provider_logout_replays,screen_track.provider_logout_fences FROM PUBLIC,screen_track_app,screen_track_media_worker;

CREATE FUNCTION screen_track.lock_provider_session(p_issuer text,p_client text,p_subject text,p_sid text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_issuer IS NULL OR length(p_issuer) NOT BETWEEN 1 AND 512 OR p_client IS NULL OR length(p_client) NOT BETWEEN 1 AND 255
 OR p_subject IS NULL OR length(p_subject)>255 OR p_sid IS NULL OR length(p_sid)>255 OR (p_subject='' AND p_sid='') THEN
  RAISE EXCEPTION USING ERRCODE='ST003',MESSAGE='invalid provider session';
 END IF;
 -- Always acquire subject before SID, before account/session row locks.
 IF p_subject<>'' THEN PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array('screen-track:provider:sub',p_issuer,p_client,p_subject)::text,0)); END IF;
 IF p_sid<>'' THEN PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array('screen-track:provider:sid',p_issuer,p_client,p_sid)::text,0)); END IF;
END $$;

CREATE FUNCTION screen_track.prepare_provider_session(p_issuer text,p_client text,p_subject text,p_sid text,p_iat bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM screen_track.lock_provider_session(p_issuer,p_client,p_subject,p_sid);
 IF p_subject='' OR p_sid='' OR p_iat IS NULL OR to_timestamp(p_iat)>clock_timestamp()+interval '30 seconds'
 OR to_timestamp(p_iat)<clock_timestamp()-interval '15 minutes' OR EXISTS (
  SELECT 1 FROM screen_track.provider_logout_fences f WHERE f.issuer=p_issuer AND f.client_id=p_client AND f.issued_at>=to_timestamp(p_iat)
  AND ((f.kind='sub' AND f.target=p_subject) OR (f.kind='sid' AND f.target=p_sid AND (f.subject='' OR f.subject=p_subject)))
 ) THEN RAISE EXCEPTION USING ERRCODE='ST003',MESSAGE='provider session revoked'; END IF;
END $$;

CREATE FUNCTION screen_track.issue_provider_session(p_account uuid,p_token bytea,p_prior bytea,p_ttl integer,p_elevated integer,p_issuer text,p_client text,p_subject text,p_sid text,p_iat bigint)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE started timestamptz:=clock_timestamp(); ends timestamptz:=started+p_ttl*interval '1 second';
BEGIN
 PERFORM screen_track.prepare_provider_session(p_issuer,p_client,p_subject,p_sid,p_iat);
 IF p_ttl NOT BETWEEN 1 AND 86400 OR p_elevated NOT BETWEEN 0 AND 300 OR NOT EXISTS (
  SELECT 1 FROM screen_track.accounts a WHERE a.id=p_account AND a.issuer=p_issuer AND a.subject=p_subject AND a.disabled_at IS NULL
 ) THEN RAISE EXCEPTION USING ERRCODE='ST003',MESSAGE='invalid provider account'; END IF;
 IF p_elevated>0 THEN
  DELETE FROM screen_track.sessions WHERE token_hash=p_prior AND account_id=p_account AND expires_at>started;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='ST003',MESSAGE='session invalid for step-up'; END IF;
 ELSIF p_prior IS NOT NULL THEN DELETE FROM screen_track.sessions WHERE token_hash=p_prior; END IF;
 INSERT INTO screen_track.sessions(token_hash,account_id,created_at,expires_at,elevated_until,provider_client,provider_sid,provider_issued_at)
 VALUES(p_token,p_account,started,ends,CASE WHEN p_elevated>0 THEN least(ends,started+p_elevated*interval '1 second') END,p_client,p_sid,to_timestamp(p_iat));
 RETURN ends;
END $$;

CREATE FUNCTION screen_track.apply_provider_logout(p_issuer text,p_client text,p_subject text,p_sid text,p_iat bigint,p_jti bytea,p_exp bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE logout_at timestamptz:=to_timestamp(p_iat); fence_kind text; fence_target text; fence_subject text;
BEGIN
 PERFORM screen_track.lock_provider_session(p_issuer,p_client,p_subject,p_sid);
 IF p_iat IS NULL OR logout_at<clock_timestamp()-interval '5 minutes' OR logout_at>clock_timestamp()+interval '30 seconds'
 OR p_exp IS NULL OR to_timestamp(p_exp)<=clock_timestamp() OR p_exp<=p_iat OR p_exp>p_iat+600 OR p_jti IS NULL OR octet_length(p_jti)<>32 THEN
  RAISE EXCEPTION USING ERRCODE='ST003',MESSAGE='invalid provider logout';
 END IF;
 INSERT INTO screen_track.provider_logout_replays(issuer,client_id,jti_hash,expires_at)
 VALUES(p_issuer,p_client,p_jti,to_timestamp(p_exp)+interval '1 minute') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 fence_kind:=CASE WHEN p_sid<>'' THEN 'sid' ELSE 'sub' END;
 fence_target:=CASE WHEN p_sid<>'' THEN p_sid ELSE p_subject END;
 fence_subject:=CASE WHEN p_sid<>'' THEN p_subject ELSE '' END;
 INSERT INTO screen_track.provider_logout_fences(issuer,client_id,kind,target,subject,issued_at,expires_at)
 VALUES(p_issuer,p_client,fence_kind,fence_target,fence_subject,logout_at,clock_timestamp()+interval '26 hours')
 ON CONFLICT(issuer,client_id,kind,target,subject) DO UPDATE
 SET issued_at=greatest(provider_logout_fences.issued_at,EXCLUDED.issued_at),expires_at=greatest(provider_logout_fences.expires_at,EXCLUDED.expires_at);
 DELETE FROM screen_track.sessions s USING screen_track.accounts a
 WHERE s.account_id=a.id AND a.issuer=p_issuer AND s.provider_client=p_client AND s.provider_issued_at<=logout_at
 AND (p_subject='' OR a.subject=p_subject) AND (p_sid='' OR s.provider_sid=p_sid);
 RETURN true;
END $$;

-- Keep existing bounded auth maintenance, adding private replay/fence cleanup.
CREATE OR REPLACE FUNCTION screen_track.purge_auth_state(p_batch integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE batch integer:=least(500,greatest(0,p_batch));
BEGIN
 DELETE FROM screen_track.sessions WHERE token_hash IN (
 SELECT token_hash FROM screen_track.sessions WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
 DELETE FROM screen_track.login_flows WHERE state_hash IN (
 SELECT state_hash FROM screen_track.login_flows WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
 DELETE FROM screen_track.rate_limits WHERE bucket IN (
 SELECT bucket FROM screen_track.rate_limits WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
 DELETE FROM screen_track.provider_logout_replays WHERE (issuer,client_id,jti_hash) IN (
  SELECT issuer,client_id,jti_hash FROM screen_track.provider_logout_replays WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
 DELETE FROM screen_track.provider_logout_fences WHERE (issuer,client_id,kind,target,subject) IN (
  SELECT issuer,client_id,kind,target,subject FROM screen_track.provider_logout_fences WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT batch FOR UPDATE SKIP LOCKED);
END $$;
REVOKE ALL ON FUNCTION screen_track.issue_session(uuid,bytea,bytea,integer,integer) FROM screen_track_app;
REVOKE ALL ON FUNCTION screen_track.lock_provider_session(text,text,text,text),screen_track.prepare_provider_session(text,text,text,text,bigint),screen_track.issue_provider_session(uuid,bytea,bytea,integer,integer,text,text,text,text,bigint),screen_track.apply_provider_logout(text,text,text,text,bigint,bytea,bigint),screen_track.purge_auth_state(integer) FROM PUBLIC,screen_track_media_worker;
GRANT EXECUTE ON FUNCTION screen_track.prepare_provider_session(text,text,text,text,bigint),screen_track.issue_provider_session(uuid,bytea,bytea,integer,integer,text,text,text,text,bigint),screen_track.apply_provider_logout(text,text,text,text,bigint,bytea,bigint),screen_track.purge_auth_state(integer) TO screen_track_app;
