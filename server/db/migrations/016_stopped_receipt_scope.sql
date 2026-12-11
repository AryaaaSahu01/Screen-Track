-- Like media operation receipts, admission request identities belong to an
-- account across workspaces. Reading only its own receipt is necessary to
-- reject cross-workspace request reuse before any new recording is inserted.
-- INSERT still requires the current active business scope; no content RLS changes.
ALTER POLICY own_stopped_admission ON screen_track.stopped_admissions
 USING(account_id=screen_track.actor_id());
