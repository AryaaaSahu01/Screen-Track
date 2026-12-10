package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
)

func readyAccessFixture(t *testing.T) (*encryptionFixture, signedIn, string, string, []byte) {
	t.Helper()
	f := newEncryptionFixture(t)
	a := f.login(t, "access-audit")
	pub, key := enrollFixtureKey(t, f, a)
	rec, wid := encryptedRecord(t, a, "fast")
	d, payload, _ := encryptedFixtureArtifact(t, a, wid, rec, "fast", pub, key)
	id := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"].(string)
	path := rec + "/uploads/" + id
	uploadEncryptedBytes(t, a, path, payload)
	a.hit(t, "POST", path+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	w, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := w.Stop(ctx); err != nil {
			t.Error(err)
		}
	})
	mediaWait(t, func() bool { return a.hit(t, "GET", path, nil).expect(t, 200).object(t)["state"] == "ready" })
	return f, a, rec, id, payload
}

func TestMediaAccessAudit(t *testing.T) {
	f, a, rec, id, payload := readyAccessFixture(t)
	wid := strings.Split(rec, "/")[4]
	count := func(action string) int {
		t.Helper()
		var n int
		if err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.audit_events WHERE workspace_id=$1 AND actor_id=$2 AND target_id=$3 AND subject_id=$2 AND action=$4", wid, a.id, id, action).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	bytePath := rec + "/media/fast"
	for i, c := range []struct {
		method  string
		headers map[string]string
		status  int
	}{
		{"GET", nil, 200}, {"HEAD", nil, 200}, {"GET", map[string]string{"Range": "bytes=3-19"}, 206},
		{"GET", map[string]string{"Range": "bytes=999999-"}, 416}, {"GET", map[string]string{"Range": "bytes=0-1,3-4"}, 416},
		{"GET", map[string]string{"If-None-Match": "\"" + mediaHash(payload) + "\""}, 304},
		{"GET", map[string]string{"If-Match": "\"different\""}, 412},
	} {
		r := mediaBinary(t, a.testBrowser, c.method, bytePath, nil, c.headers).expect(t, c.status)
		if c.method == "HEAD" && len(r.raw) != 0 {
			t.Fatal("HEAD body")
		}
		if c.status == 200 && c.method == "GET" && !bytes.Equal(r.raw, payload) {
			t.Fatal("protected bytes changed")
		}
		if got := count("media.read_authorized"); got != i+1 {
			t.Fatalf("one durable byte authorization per external request: got %d want %d", got, i+1)
		}
	}
	for i, method := range []string{"GET", "HEAD"} {
		mediaBinary(t, a.testBrowser, method, bytePath+"/encryption", nil, nil).expect(t, 200)
		if got := count("media.descriptor_read_authorized"); got != i+1 {
			t.Fatalf("descriptor audit got%d want%d", got, i+1)
		}
	}
	before := count("media.read_authorized")
	object := filepath.Join(f.cfg.Media.Root, id, "data")
	if err := os.Rename(object, object+".held"); err != nil {
		t.Fatal(err)
	}
	defer os.Rename(object+".held", object)
	a.hit(t, "GET", bytePath, nil).expect(t, 503)
	if count("media.read_authorized") != before {
		t.Fatal("missing file was audited as readable")
	}
	if err := os.Rename(object+".held", object); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(object, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(object, int64(len(payload)-1)); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "GET", bytePath, nil).expect(t, 503)
	if err := os.WriteFile(object, payload, 0400); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(object, 0400); err != nil {
		t.Fatal(err)
	}
	if count("media.read_authorized") != before {
		t.Fatal("truncated file got byte authorization event")
	}
	// Required audit persistence must commit before ANY protected response.
	tx, err := f.admin.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(t.Context(), "LOCK TABLE screen_track.audit_events IN ACCESS EXCLUSIVE MODE"); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{bytePath, bytePath + "/encryption"} {
		r := a.hit(t, "GET", p, nil).expect(t, 503)
		if bytes.Contains(r.raw, payload) || bytes.Contains(r.raw, []byte("private_metadata")) {
			t.Fatal("audit failure released protected response")
		}
	}
	if err = tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if count("media.read_authorized") != before {
		t.Fatal("failed audit committed event")
	}
	if a.hit(t, "GET", rec+"/uploads/"+id, nil).expect(t, 200).object(t)["state"] != "ready" {
		t.Fatal("audit failure mutated upload")
	}
	t.Log("authorized GET/HEAD/range/conditional events are per request, not delivered/watched/decrypted receipts")
}

func TestMediaReadAdmission(t *testing.T) {
	f, a, rec, _, _ := readyAccessFixture(t)
	path := rec + "/media/fast"
	bucket := sha256.Sum256([]byte("screen-track:rate:media_read:" + a.id))
	if _, err := f.admin.Exec(t.Context(), "INSERT INTO screen_track.rate_limits(bucket,hits,expires_at) VALUES($1,599,clock_timestamp()+interval '60 seconds') ON CONFLICT(bucket) DO UPDATE SET hits=599,expires_at=EXCLUDED.expires_at", bucket[:]); err != nil {
		t.Fatal(err)
	}
	mediaBinary(t, a.testBrowser, "HEAD", path, nil, nil).expect(t, 200)
	var hits int
	var version string
	if err := f.admin.QueryRow(t.Context(), "SELECT hits,xmin::text FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&hits, &version); err != nil {
		t.Fatal(err)
	}
	if hits != 600 {
		t.Fatalf("admission consumed %d; want600 (once per external request)", hits)
	}
	for _, p := range []string{path, path + "/encryption", path} {
		r := a.hit(t, "GET", p, nil).expect(t, 429)
		retry, err := strconv.Atoi(r.header.Get("Retry-After"))
		if err != nil || retry < 1 || retry > 60 {
			t.Fatal("unbounded/missing Retry-After")
		}
	}
	var after string
	if err := f.admin.QueryRow(t.Context(), "SELECT xmin::text FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&after); err != nil {
		t.Fatal(err)
	}
	if after != version {
		t.Fatal("exhausted counter was updated")
	}
	// Exhausted reads should not enter another row-write/lock path at all.
	// A separate shared lock permits read-only observation but blocks UPSERT.
	locked, err := f.admin.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer locked.Rollback(context.Background())
	if _, err = locked.Exec(t.Context(), "SELECT hits FROM screen_track.rate_limits WHERE bucket=$1 FOR SHARE", bucket[:]); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "GET", path, nil).expect(t, 429)
	if err = locked.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	var rowsBefore, rowsAfter int
	if err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.rate_limits").Scan(&rowsBefore); err != nil {
		t.Fatal(err)
	}
	makeBrowser(t, f.api.URL).hit(t, "GET", path, nil).expect(t, 401)
	if err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.rate_limits").Scan(&rowsAfter); err != nil || rowsBefore != rowsAfter {
		t.Fatal("unauthenticated read inserted a bucket", err)
	}
	if _, err := f.admin.Exec(t.Context(), "UPDATE screen_track.rate_limits SET expires_at=clock_timestamp()-interval '1 second' WHERE bucket=$1", bucket[:]); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "GET", path+"/encryption", nil).expect(t, 200)
	if err := f.admin.QueryRow(t.Context(), "SELECT hits FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&hits); err != nil || hits != 1 {
		t.Fatal("window did not reset", err)
	}
}

func TestMediaReadAdmissionConcurrent(t *testing.T) {
	f, a, rec, id, _ := readyAccessFixture(t)
	bucket := sha256.Sum256([]byte("screen-track:rate:media_read:" + a.id))
	if _, err := f.admin.Exec(t.Context(), "INSERT INTO screen_track.rate_limits(bucket,hits,expires_at) VALUES($1,590,clock_timestamp()+interval '60 seconds')", bucket[:]); err != nil {
		t.Fatal(err)
	}
	results := make(chan int, 20)
	var group sync.WaitGroup
	for i := 0; i < 20; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			r, err := a.request("HEAD", rec+"/media/fast", testOrigin, nil)
			if err != nil {
				results <- 0
			} else {
				results <- r.status
			}
		}()
	}
	group.Wait()
	close(results)
	accepted, limited := 0, 0
	for status := range results {
		switch status {
		case 200:
			accepted++
		case 429:
			limited++
		default:
			t.Fatalf("unexpected concurrent status%d", status)
		}
	}
	var hits, events int
	if err := f.admin.QueryRow(t.Context(), "SELECT hits FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&hits); err != nil {
		t.Fatal(err)
	}
	if err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.audit_events WHERE target_id=$1 AND action='media.read_authorized'", id).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if hits != 600 || accepted != 10 || limited != 10 || events != 10 {
		t.Fatalf("concurrent admission/audit mismatch: hits%d accepted%d limited%d events%d", hits, accepted, limited, events)
	}
}

func TestMediaAccessRevocationRace(t *testing.T) {
	f, a, rec, _, _ := readyAccessFixture(t)
	wid := strings.Split(rec, "/")[4]
	// Only this synthetic fixture workspace is restored for its normal authorized
	// media cleanup; no migration ledger, user workspace or quota is reset.
	defer func() {
		if _, err := f.admin.Exec(context.Background(), "UPDATE screen_track.workspaces SET archived_at=NULL WHERE id=$1", wid); err != nil {
			t.Error(err)
		}
	}()
	tx, err := f.admin.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(t.Context(), "SELECT screen_track.lock_workspace($1)", wid); err != nil {
		t.Fatal(err)
	}
	type result struct {
		reply testReply
		err   error
	}
	done := make(chan result, 1)
	go func() { r, err := a.request("GET", rec+"/media/fast", testOrigin, nil); done <- result{r, err} }()
	deadline := time.Now().Add(time.Second)
	for {
		select {
		case r := <-done:
			t.Fatalf("protected read bypassed final workspace fence: status%d error%v", r.reply.status, r.err)
		default:
		}
		var blocked bool
		err = f.admin.QueryRow(t.Context(), "SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.datname=current_database() AND a.usename='screen_track_app' AND l.locktype='advisory' AND NOT l.granted)").Scan(&blocked)
		if err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("final revalidation never waited on workspace fence")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if _, err = tx.Exec(t.Context(), "UPDATE screen_track.workspaces SET archived_at=clock_timestamp() WHERE id=$1", wid); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatal(r.err)
		}
		r.reply.expect(t, 404)
	case <-time.After(4 * time.Second):
		t.Fatal("read did not finish after revocation")
	}
	var n int
	if err = f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.audit_events WHERE workspace_id=$1 AND action='media.read_authorized'", wid).Scan(&n); err != nil || n != 0 {
		t.Fatal("revoked request wrote audit", err)
	}
}

func TestMediaAccessBoundaries(t *testing.T) {
	f, owner, rec, id, payload := readyAccessFixture(t)
	wid := strings.Split(rec, "/")[4]
	w := "/api/v1/workspaces/" + wid
	path := rec + "/media/fast"
	upload := rec + "/uploads/" + id
	reviewer, unassigned, coordinator, member, foreign := f.login(t, "audit-reviewer"), f.login(t, "audit-unassigned"), f.login(t, "audit-coordinator"), f.login(t, "audit-member"), f.login(t, "audit-foreign")
	for _, entry := range []struct {
		who  signedIn
		role string
	}{{reviewer, "reviewer"}, {unassigned, "reviewer"}, {coordinator, "coordinator"}, {member, "member"}} {
		token := identity.NewToken()
		owner.hit(t, "POST", w+"/invitations", map[string]any{"email": entry.who.email, "role": entry.role, "token": token}).expect(t, 201)
		entry.who.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, 200)
	}
	owner.hit(t, "PUT", w+"/reviewer-assignments/"+reviewer.id+"/"+owner.id, nil).expect(t, 204)
	// Administrative role has no content-grant authority, even with fresh MFA.
	coordinator.elevate(t, f.issuer)
	coordinator.hit(t, "PUT", w+"/members/"+coordinator.id+"/role", map[string]any{"role": "reviewer"}).expect(t, 403)
	coordinator.hit(t, "PUT", w+"/reviewer-assignments/"+coordinator.id+"/"+owner.id, nil).expect(t, 403)
	coordinator.hit(t, "POST", w+"/invitations", map[string]any{"email": foreign.email, "role": "reviewer", "token": identity.NewToken()}).expect(t, 403)
	descriptor := owner.hit(t, "GET", path+"/encryption", nil).expect(t, 200).object(t)["encryption"]
	for _, entry := range []struct {
		who     signedIn
		visible bool
	}{{owner, true}, {reviewer, true}, {unassigned, false}, {coordinator, false}, {member, false}, {foreign, false}} {
		status := 404
		if entry.visible {
			status = 200
		}
		entry.who.hit(t, "GET", path, nil).expect(t, status)
		mediaBinary(t, entry.who.testBrowser, "HEAD", path, nil, nil).expect(t, status)
		rangeStatus := 404
		if entry.visible {
			rangeStatus = 206
		}
		mediaBinary(t, entry.who.testBrowser, "GET", path, nil, map[string]string{"Range": "bytes=0-15"}).expect(t, rangeStatus)
		entry.who.hit(t, "GET", path+"/encryption", nil).expect(t, status)
		// Independently use the restricted runtime role and real session binder.
		tx, err := f.uploads.Pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(context.Background())
		if _, err = tx.Exec(t.Context(), "SELECT * FROM screen_track.bind_session($1)", identity.HashToken(entry.who.session())); err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.workspace',$1,true)", wid); err != nil {
			t.Fatal(err)
		}
		var n int
		err = tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.media_uploads WHERE id=$1", id).Scan(&n)
		if err != nil || ((n == 1) != entry.visible) {
			t.Fatal("runtime media RLS differed from authorized visibility", err)
		}
		tx.Rollback(t.Context())
		if entry.who.id != owner.id {
			entry.who.hit(t, "GET", upload, nil).expect(t, 404)
			for _, operation := range []string{"complete", "cancel"} {
				entry.who.hit(t, "POST", upload+"/"+operation, map[string]any{"request_id": testUUID()}).expect(t, 404)
			}
			mediaBinary(t, entry.who.testBrowser, "PUT", upload+"/chunks/0", payload[:1024], mediaChunkHeaders(testUUID(), payload[:1024])).expect(t, 404)
			entry.who.hit(t, "POST", rec+"/encrypted-uploads", map[string]any{"request_id": descriptor.(map[string]any)["artifact_id"], "encryption": descriptor}).expect(t, 404)
		}
	}
	// Reviewer assignment removal and membership removal invalidate all surfaces.
	foreign.elevate(t, f.issuer)
	_, otherWorkspace := encryptedRecord(t, foreign, "fast")
	for _, foreignPath := range []string{
		strings.Replace(path, wid, otherWorkspace, 1),
		strings.Replace(path, strings.Split(rec, "/")[6], testUUID(), 1),
		upload[:strings.LastIndex(upload, "/")+1] + testUUID(),
	} {
		owner.hit(t, "GET", foreignPath, nil).expect(t, 404)
	}
	owner.hit(t, "DELETE", w+"/reviewer-assignments/"+reviewer.id+"/"+owner.id, nil).expect(t, 204)
	reviewer.hit(t, "GET", path, nil).expect(t, 404)
	owner.hit(t, "DELETE", w+"/members/"+reviewer.id, nil).expect(t, 204)
	for _, p := range []string{path, path + "/encryption", upload} {
		reviewer.hit(t, "GET", p, nil).expect(t, 404)
	}
	// Current role/actor never persists in a pooled connection after the transaction.
	c, err := f.uploads.Pool.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Release()
	tx, err := c.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT * FROM screen_track.bind_session($1)", identity.HashToken(owner.session())); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.workspace',$1,true)", wid); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	var clean bool
	if err = c.QueryRow(t.Context(), "SELECT screen_track.actor_id() IS NULL AND screen_track.tenant_id() IS NULL").Scan(&clean); err != nil || !clean {
		t.Fatal("pooled authority leaked", err)
	}
	c.Release()
	if _, err = f.worker.Exec(t.Context(), "INSERT INTO screen_track.audit_events(workspace_id,actor_id,action,target_id,subject_id) VALUES($1,$2,'media.read_authorized',$3,$2)", wid, owner.id, id); err == nil {
		t.Fatal("worker received API audit-write permission")
	}
	var dangerous int
	if err = f.admin.QueryRow(t.Context(), "SELECT count(*) FROM pg_roles WHERE rolname IN('screen_track_app','screen_track_media_worker') AND (rolsuper OR rolbypassrls OR pg_has_role(oid,'screen_track_owner','MEMBER'))").Scan(&dangerous); err != nil || dangerous != 0 {
		t.Fatal("runtime role privilege widened", err)
	}
	// Disabled and expired sessions do not get read-admission or audit writes.
	versions := make(map[string]string)
	for _, actor := range []signedIn{unassigned, member} {
		bucket := sha256.Sum256([]byte("screen-track:rate:media_read:" + actor.id))
		var version string
		if err = f.admin.QueryRow(t.Context(), "SELECT xmin::text FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&version); err != nil {
			t.Fatal(err)
		}
		versions[actor.id] = version
	}
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.accounts SET disabled_at=clock_timestamp() WHERE id=$1", unassigned.id); err != nil {
		t.Fatal(err)
	}
	unassigned.hit(t, "GET", path, nil).expect(t, 401)
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.sessions SET created_at=clock_timestamp()-interval '1 hour',elevated_until=clock_timestamp()-interval '2 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE account_id=$1", member.id); err != nil {
		t.Fatal(err)
	}
	member.hit(t, "GET", path+"/encryption", nil).expect(t, 401)
	for _, actor := range []signedIn{unassigned, member} {
		mediaBinary(t, actor.testBrowser, "HEAD", path, nil, nil).expect(t, 401)
		mediaBinary(t, actor.testBrowser, "GET", path, nil, map[string]string{"Range": "bytes=0-9"}).expect(t, 401)
		actor.hit(t, "GET", upload, nil).expect(t, 401)
		for _, op := range []string{"complete", "cancel"} {
			actor.hit(t, "POST", upload+"/"+op, map[string]any{"request_id": testUUID()}).expect(t, 401)
		}
		mediaBinary(t, actor.testBrowser, "PUT", upload+"/chunks/0", payload[:1024], mediaChunkHeaders(testUUID(), payload[:1024])).expect(t, 401)
		bucket := sha256.Sum256([]byte("screen-track:rate:media_read:" + actor.id))
		var version string
		if err = f.admin.QueryRow(t.Context(), "SELECT xmin::text FROM screen_track.rate_limits WHERE bucket=$1", bucket[:]).Scan(&version); err != nil || version != versions[actor.id] {
			t.Fatal("disabled/expired actor updated admission counter", err)
		}
	}
	var deniedEvents int
	if err = f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.audit_events WHERE workspace_id=$1 AND action IN('media.read_authorized','media.descriptor_read_authorized') AND actor_id=ANY($2::uuid[])", wid, []string{unassigned.id, coordinator.id, member.id, foreign.id}).Scan(&deniedEvents); err != nil || deniedEvents != 0 {
		t.Fatal("denied actor got workspace access audit", err)
	}
}
