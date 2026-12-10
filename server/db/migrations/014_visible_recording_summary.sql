-- Narrow cross-tenant scalar capability. It does not broaden recording RLS.
-- Membership/account eligibility belongs to the current actor; owners retain
-- existing visibility of finalized recordings from offboarded recorders.
CREATE FUNCTION screen_track.visible_business_sessions() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)
 FROM screen_track.accounts a
 JOIN screen_track.memberships m ON m.account_id=a.id AND m.active
 JOIN screen_track.workspaces w ON w.id=m.workspace_id AND w.kind='business' AND w.archived_at IS NULL
 JOIN screen_track.recordings r ON r.workspace_id=w.id AND r.status='local_finalized'
 WHERE a.id=screen_track.actor_id() AND a.disabled_at IS NULL
 AND (r.account_id=a.id OR w.owner_id=a.id OR (m.role='reviewer' AND EXISTS (
  SELECT 1 FROM screen_track.reviewer_assignments ra
  WHERE ra.workspace_id=w.id AND ra.reviewer_id=a.id AND ra.subject_id=r.account_id
 )));
$$;
REVOKE ALL ON FUNCTION screen_track.visible_business_sessions() FROM PUBLIC,screen_track_media_worker;
GRANT EXECUTE ON FUNCTION screen_track.visible_business_sessions() TO screen_track_app;
