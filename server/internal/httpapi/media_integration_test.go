package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/db/migrations"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func mediaWait(t *testing.T, check func() bool) {
	t.Helper()
	timer := time.NewTimer(25 * time.Second)
	defer timer.Stop()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		if check() {
			return
		}
		select {
		case <-timer.C:
			t.Fatal("media condition did not complete")
		case <-tick.C:
		case <-t.Context().Done():
			t.Fatal("test context ended")
		}
	}
}
func mediaHash(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func mediaBinary(t *testing.T, b testBrowser, method, path string, data []byte, headers map[string]string) testReply {
	t.Helper()
	req, err := http.NewRequest(method, b.base+path, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", testOrigin)
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	if headers["Transfer-Encoding"] == "chunked" {
		req.ContentLength = -1
		req.TransferEncoding = []string{"chunked"}
		req.Header.Del("Transfer-Encoding")
	}
	res, err := b.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return testReply{res.StatusCode, res.Header, raw}
}
func mediaChunkHeaders(id string, data []byte) map[string]string {
	return map[string]string{"Content-Type": "application/octet-stream", "X-Upload-Request-ID": id, "X-Chunk-SHA256": mediaHash(data)}
}

// Real HTTP, PostgreSQL, River and ffprobe. Only the signed OIDC issuer and
// synthetic canvas files are controlled fixtures; no production identity is used.
func TestMediaIngestion(t *testing.T) {
	ownerDSN, appDSN, workerDSN := os.Getenv("INTEGRATION_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_APP_DATABASE_URL"), os.Getenv("INTEGRATION_WORKER_DATABASE_URL")
	if ownerDSN == "" && appDSN == "" && workerDSN == "" {
		t.Skip("set all three isolated PostgreSQL DSNs")
	}
	if ownerDSN == "" || appDSN == "" || workerDSN == "" {
		t.Fatal("all three integration database roles required")
	}
	parsed, err := pgx.ParseConfig(ownerDSN)
	if err != nil || !strings.HasSuffix(parsed.Database, "_test") {
		t.Fatal("isolated *_test database required")
	}
	admin, err := pgx.Connect(t.Context(), ownerDSN)
	if err != nil {
		t.Fatal("owner cannot connect")
	}
	defer admin.Close(context.Background())
	if err = migrations.Run(t.Context(), admin); err != nil {
		t.Fatal(err)
	}
	data, err := store.Open(t.Context(), appDSN, 12)
	if err != nil {
		t.Fatal(err)
	}
	defer data.Pool.Close()
	workerPool, err := pgxpool.New(t.Context(), workerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer workerPool.Close()
	issuer := newTestIssuer(t)
	var count int32
	if err = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.accounts").Scan(&count); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{Origin: testOrigin, OIDCIssuer: issuer.server.URL, OIDCClientID: testClientID, OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR, AdmissionLimit: count + 100,
		BusinessLimit: 30, MemberLimit: 30, MonthlyActiveLimitMS: 100_000_000, MaxSessionActiveMS: 100_000, MaxOpenReservations: 20, SessionTTL: time.Hour, CaptureLeaseTTL: time.Minute, ReservationTTL: time.Hour}
	cfg.Media = config.DefaultMedia(t.TempDir() + "/private")
	cfg.Media.AdoptLegacyRoot = true // isolated fixtures intentionally use multiple roots per test DB

	cfg.Media.ChunkBytes = 1024
	cfg.Media.MaxFileBytes = 1 << 20
	cfg.Media.StagingBytes = 64 << 20
	cfg.Media.StorageBytes = 128 << 20
	cfg.Media.MaxUploads = 256
	provider, err := identity.Open(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	uploads, err := media.NewService(t.Context(), cfg.Media, data.Pool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer uploads.Close()
	handler := New(cfg, data, provider, logger, uploads)
	api := httptest.NewUnstartedServer(handler)
	api.Config.ReadTimeout = 10 * time.Second
	api.Config.WriteTimeout = 22 * time.Second
	api.Start()
	defer api.Close()
	run := testUUID()
	login := func(label string) signedIn {
		return makeBrowser(t, api.URL).login(t, issuer, label+run, label+run+"@example.test")
	}
	owner, member, reviewer, coordinator, outsider, leaving := login("owner"), login("member"), login("reviewer"), login("coordinator"), login("outsider"), login("leaving")
	workspace := owner.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Private media acceptance", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	w := "/api/v1/workspaces/" + workspace
	invite := func(who signedIn, role string) {
		t.Helper()
		token := identity.NewToken()
		owner.hit(t, "POST", w+"/invitations", map[string]any{"email": who.email, "role": role, "token": token}).expect(t, 201)
		who.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, 200)
	}
	owner.elevate(t, issuer)
	invite(member, "member")
	invite(reviewer, "reviewer")
	invite(coordinator, "coordinator")
	invite(leaving, "member")
	owner.hit(t, "PUT", w+"/reviewer-assignments/"+reviewer.id+"/"+member.id, nil).expect(t, 204)
	record := func(who signedIn, mode, status string) string {
		t.Helper()
		path := w + "/recordings/" + testUUID()
		capture := testUUID()
		who.hit(t, "PUT", path+"/capture", map[string]any{"capture_id": capture, "mode": mode, "max_active_ms": 10000}).expect(t, 201)
		markLegacyRecording(t, admin, path) // this existing suite exercises pre-migration plaintext records
		if status != "open" {
			body := map[string]any{"capture_id": capture, "status": status}
			if status == "local_finalized" {
				body["active_ms"] = 2000
			}
			who.hit(t, "PUT", path+"/finish", body).expect(t, 200)
		}
		return path
	}
	payload, err := os.ReadFile("../media/testdata/canvas-h264.mp4")
	if err != nil {
		t.Fatal(err)
	}
	pictures, err := os.ReadFile("../media/testdata/canvas-vp9.webm")
	if err != nil {
		t.Fatal(err)
	}
	intent := func(artifact, mime string, body []byte, duration int) map[string]any {
		return map[string]any{"request_id": testUUID(), "artifact": artifact, "content_type": mime, "total_bytes": len(body), "sha256": mediaHash(body), "manifest": map[string]any{"width": 64, "height": 48, "duration_ms": duration}}
	}
	create := func(who signedIn, rec string, body map[string]any) string {
		t.Helper()
		return rec + "/uploads/" + who.hit(t, "POST", rec+"/uploads", body).expect(t, 201).object(t)["id"].(string)
	}
	progress := func(who signedIn, path string) map[string]any {
		return who.hit(t, "GET", path, nil).expect(t, 200).object(t)
	}
	putAll := func(who signedIn, path string, body []byte) {
		t.Helper()
		for offset := 0; offset < len(body); offset += 1024 {
			chunk := body[offset:min(offset+1024, len(body))]
			mediaBinary(t, who.testBrowser, "PUT", path+"/chunks/"+strconv.Itoa(offset), chunk, mediaChunkHeaders(testUUID(), chunk)).expect(t, 204)
		}
	}
	action := func() map[string]any { return map[string]any{"request_id": testUUID()} }
	rec := record(member, "both", "local_finalized")
	if member.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_playable"] != false {
		t.Fatal("recording without files is playable")
	}
	firstIntent := intent("fast", "video/mp4", payload, 2113)
	fast := create(member, rec, firstIntent)
	recovered := create(member, rec, firstIntent)
	if fast != recovered {
		t.Fatal("create replay changed intent")
	}
	firstIntent["total_bytes"] = len(payload) + 1
	member.hit(t, "POST", rec+"/uploads", firstIntent).expect(t, 409)
	fastID := fast[strings.LastIndex(fast, "/")+1:]
	// Real capacity probe, deliberately raised free-space policy on a separate API
	// instance, not a fake success response or mutation of a running config.
	available, err := uploads.Storage.FreeBytes()
	if err != nil {
		t.Fatal(err)
	}
	pressureCfg := cfg
	pressureCfg.Media.MinFreeBytes = available + (64 << 20)
	pressureService, err := media.NewService(t.Context(), pressureCfg.Media, data.Pool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer pressureService.Close()
	pressureAPI := httptest.NewServer(New(pressureCfg, data, provider, logger, pressureService))
	defer pressureAPI.Close()
	pressureMember := member
	pressureMember.base = pressureAPI.URL
	pressureMember.hit(t, "POST", rec+"/uploads", intent("screenshots", "video/webm", pictures, 2087)).expect(t, 507)
	pressureMember.hit(t, "GET", fast, nil).expect(t, 200)

	member.hit(t, "POST", fast+"/complete", action()).expect(t, 409)
	for _, offset := range []string{"-1", "not-an-offset", "9223372036854775808"} {
		mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/"+offset, payload[:1024], mediaChunkHeaders(testUUID(), payload[:1024])).expect(t, 409)
	}
	makeBrowser(t, api.URL).hit(t, "GET", fast, nil).expect(t, 401)
	for _, who := range []signedIn{owner, reviewer, coordinator, outsider} {
		who.hit(t, "GET", fast, nil).expect(t, 404)
		who.hit(t, "POST", fast+"/complete", action()).expect(t, 404)
		who.hit(t, "POST", fast+"/cancel", action()).expect(t, 404)
		mediaBinary(t, who.testBrowser, "PUT", fast+"/chunks/0", payload[:1024], mediaChunkHeaders(testUUID(), payload[:1024])).expect(t, 404)
		who.hit(t, "POST", rec+"/uploads", intent("screenshots", "video/webm", pictures, 2087)).expect(t, 404)
	}
	cross := strings.Replace(fast, workspace, testUUID(), 1)
	member.hit(t, "GET", cross, nil).expect(t, 404)
	badOrigin, err := member.request("POST", fast+"/complete", "https://elsewhere.invalid", action())
	if err != nil {
		t.Fatal(err)
	}
	badOrigin.expect(t, 403)
	big := intent("fast", "video/mp4", payload, 2113)
	big["total_bytes"] = 1<<20 + 1
	member.hit(t, "POST", rec+"/uploads", big).expect(t, 413)
	largeJSON := intent("fast", "video/mp4", payload, 2113)
	largeJSON["request_id"] = strings.Repeat("x", 33<<10)
	member.hit(t, "POST", rec+"/uploads", largeJSON).expect(t, 413)
	// Actual interrupted HTTP body: hold the first chunk open, observe the SQL
	// claim committed, verify no idle transaction, then half-close the TCP stream.
	chunk := payload[:1024]
	chunkID := testUUID()
	headers := mediaChunkHeaders(chunkID, chunk)
	slowAPI := httptest.NewUnstartedServer(handler)
	slowAPI.Config.ReadTimeout = 100 * time.Millisecond
	slowAPI.Config.WriteTimeout = 100 * time.Millisecond
	slowAPI.Start()
	defer slowAPI.Close()
	target, _ := url.Parse(slowAPI.URL)
	connection, err := net.Dial("tcp", target.Host)
	if err != nil {
		t.Fatal(err)
	}
	_ = connection.SetDeadline(time.Now().Add(8 * time.Second))
	_, err = fmt.Fprintf(connection, "PUT %s/chunks/0 HTTP/1.1\r\nHost: %s\r\nOrigin: %s\r\nCookie: screen_track_session=%s\r\nContent-Type: application/octet-stream\r\nContent-Length: 1024\r\nX-Upload-Request-ID: %s\r\nX-Chunk-SHA256: %s\r\n\r\n", fast, target.Host, testOrigin, member.session(), chunkID, mediaHash(chunk))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = connection.Write(chunk[:100]); err != nil {
		t.Fatal(err)
	}
	mediaWait(t, func() bool {
		var n int
		_ = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.media_chunks WHERE upload_id=$1", fastID).Scan(&n)
		return n == 1
	})
	var idle int
	if err = admin.QueryRow(t.Context(), "SELECT count(*) FROM pg_stat_activity WHERE application_name='screen-track-api' AND state='idle in transaction'").Scan(&idle); err != nil || idle != 0 {
		t.Fatal("upload held a transaction over body streaming")
	}
	timer := time.NewTimer(300 * time.Millisecond)
	<-timer.C
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/0", chunk, headers).expect(t, 409)
	if err = connection.(*net.TCPConn).CloseWrite(); err != nil {
		t.Fatal(err)
	}
	interrupted, readErr := http.ReadResponse(bufio.NewReader(connection), nil)
	if readErr == nil {
		io.Copy(io.Discard, interrupted.Body)
		interrupted.Body.Close()
		if interrupted.StatusCode < 400 {
			t.Fatal("interrupted body was accepted")
		}
	} else if !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		t.Fatal(readErr)
	}
	connection.Close()
	mediaWait(t, func() bool { return uploads.WithLock(t.Context(), fastID, func() error { return nil }) == nil })
	if progress(member, fast)["received_bytes"] != float64(0) {
		t.Fatal("partial bytes advanced authoritative progress")
	}
	wrong := append([]byte(nil), chunk...)
	wrong[0] ^= 255
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/0", wrong, headers).expect(t, 409)
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/0", chunk, headers).expect(t, 204) // acknowledgement deliberately discarded, then replayed
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/0", chunk, headers).expect(t, 204)
	if progress(member, fast)["received_bytes"] != float64(1024) {
		t.Fatal("duplicate chunk charged twice")
	}
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/0", chunk, mediaChunkHeaders(testUUID(), chunk)).expect(t, 409)
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/1", chunk, mediaChunkHeaders(testUUID(), chunk)).expect(t, 409)
	oversized := make([]byte, 1025)
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/1024", oversized, mediaChunkHeaders(testUUID(), oversized)).expect(t, 413)
	unknownLength := mediaChunkHeaders(testUUID(), chunk)
	unknownLength["Transfer-Encoding"] = "chunked"
	mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/1024", chunk, unknownLength).expect(t, 411)
	for offset := 1024; offset < len(payload); offset += 1024 {
		part := payload[offset:min(offset+1024, len(payload))]
		mediaBinary(t, member.testBrowser, "PUT", fast+"/chunks/"+strconv.Itoa(offset), part, mediaChunkHeaders(testUUID(), part)).expect(t, 204)
	}
	complete := action()
	member.hit(t, "POST", fast+"/complete", complete).expect(t, 202)
	member.hit(t, "POST", fast+"/complete", complete).expect(t, 202)
	var validations int
	if err = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND args->>'operation'='validate'", fastID).Scan(&validations); err != nil || validations != 1 {
		t.Fatal("completion replay duplicated validation job")
	}
	// Controlled corrupt/invalid/expiry/cancel inputs remain real HTTP operations.
	invalidRec := record(owner, "fast", "local_finalized")
	invalidData := []byte("not a media container")
	invalidUpload := create(owner, invalidRec, intent("fast", "video/mp4", invalidData, 1000))
	putAll(owner, invalidUpload, invalidData)
	owner.hit(t, "POST", invalidUpload+"/complete", action()).expect(t, 202)
	mismatchRec := record(owner, "fast", "local_finalized")
	mismatchIntent := intent("fast", "video/mp4", payload, 2113)
	mismatchIntent["sha256"] = strings.Repeat("0", 64)
	mismatch := create(owner, mismatchRec, mismatchIntent)
	putAll(owner, mismatch, payload)
	owner.hit(t, "POST", mismatch+"/complete", action()).expect(t, 409)
	cancelledRec := record(owner, "fast", "local_finalized")
	cancelled := create(owner, cancelledRec, intent("fast", "video/mp4", payload, 2113))
	putAll(owner, cancelled, payload)
	oldComplete := action()
	owner.hit(t, "POST", cancelled+"/complete", oldComplete).expect(t, 202)
	cancel := action()
	owner.hit(t, "POST", cancelled+"/cancel", cancel).expect(t, 204)
	owner.hit(t, "POST", cancelled+"/cancel", cancel).expect(t, 204)
	owner.hit(t, "POST", cancelled+"/complete", oldComplete).expect(t, 202)
	expiryRec := record(owner, "fast", "local_finalized")
	expiry := create(owner, expiryRec, intent("fast", "video/mp4", payload, 2113))
	expiryID := expiry[strings.LastIndex(expiry, "/")+1:]
	if _, err = admin.Exec(t.Context(), "UPDATE screen_track.media_uploads SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", expiryID); err != nil {
		t.Fatal(err)
	}
	tx, err := admin.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var exp db.ScreenTrackMediaUpload
	_ = exp.ID.Scan(expiryID)
	exp.Generation = 1
	if err = uploads.Enqueue(t.Context(), tx, exp, "expire", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	leftRec := record(leaving, "fast", "local_finalized")
	left := create(leaving, leftRec, intent("fast", "video/mp4", payload, 2113))
	putAll(leaving, left, payload)
	leaving.hit(t, "POST", left+"/complete", action()).expect(t, 202)
	owner.hit(t, "DELETE", w+"/members/"+leaving.id, nil).expect(t, 204)
	abandoned := record(owner, "fast", "abandoned")
	owner.hit(t, "POST", abandoned+"/uploads", intent("fast", "video/mp4", payload, 2113)).expect(t, 409)
	open := record(owner, "fast", "open")
	owner.hit(t, "POST", open+"/uploads", intent("fast", "video/mp4", payload, 2113)).expect(t, 409)
	// Close the open capture before finishing other acceptance flows.
	var capture string
	if err = admin.QueryRow(t.Context(), "SELECT capture_id::text FROM screen_track.recordings WHERE id=$1", open[strings.LastIndex(open, "/")+1:]).Scan(&capture); err != nil {
		t.Fatal(err)
	}
	owner.hit(t, "PUT", open+"/finish", map[string]any{"capture_id": capture, "status": "abandoned"}).expect(t, 200)
	owner.hit(t, "GET", "/ready", nil).expect(t, 503)
	runtime, err := media.StartWorker(t.Context(), cfg.Media, workerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	stopped := false
	defer func() {
		if !stopped {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = runtime.Stop(ctx)
		}
	}()
	owner.hit(t, "GET", "/ready", nil).expect(t, 200)
	mediaWait(t, func() bool { return progress(member, fast)["state"] == "ready" })
	if member.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_playable"] != false {
		t.Fatal("Both published before screenshots")
	}
	member.hit(t, "GET", rec+"/media/fast", nil).expect(t, 200)
	member.hit(t, "GET", rec+"/media/screenshots", nil).expect(t, 404)
	for _, entry := range []struct {
		who               signedIn
		path, state, code string
	}{{owner, invalidUpload, "rejected", "invalid_media"}, {owner, mismatch, "rejected", "checksum_mismatch"}, {owner, cancelled, "cancelled", ""}, {owner, expiry, "cancelled", "upload_expired"}} {
		mediaWait(t, func() bool { return progress(entry.who, entry.path)["state"] == entry.state })
		if entry.code != "" && progress(entry.who, entry.path)["rejection_code"] != entry.code {
			t.Fatal("incorrect rejection classification")
		}
	}
	leftID := left[strings.LastIndex(left, "/")+1:]
	mediaWait(t, func() bool {
		var state, code string
		_ = admin.QueryRow(t.Context(), "SELECT state,rejection_code FROM screen_track.media_uploads WHERE id=$1", leftID).Scan(&state, &code)
		return state == "rejected" && code == "recording_ineligible"
	})
	owner.hit(t, "GET", leftRec+"/media/fast", nil).expect(t, 404)
	screenshot := create(member, rec, intent("screenshots", "video/webm", pictures, 2087))
	putAll(member, screenshot, pictures)
	member.hit(t, "POST", screenshot+"/complete", action()).expect(t, 202)
	mediaWait(t, func() bool { return member.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_playable"] == true })
	member.hit(t, "POST", fast+"/complete", complete).expect(t, 202)
	member.hit(t, "POST", fast+"/cancel", action()).expect(t, 409)
	usage := owner.hit(t, "GET", w+"/usage", nil).expect(t, 200).object(t)
	// Six finalized sessions charge once; abandoned sessions add no active time.
	if usage["used_ms"] != float64(12000) || usage["reserved_ms"] != float64(0) {
		t.Fatalf("uploads changed active-time quota: %v", usage)
	}
	delivery := rec + "/media/fast"
	full := mediaBinary(t, member.testBrowser, "GET", delivery, nil, nil).expect(t, 200)
	if !bytes.Equal(full.raw, payload) || full.header.Get("ETag") != "\""+mediaHash(payload)+"\"" || full.header.Get("Cache-Control") != "private, no-store" || full.header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("private delivery bytes/headers differ")
	}
	pressureMember.hit(t, "GET", delivery, nil).expect(t, 200)
	if err = os.Chmod(cfg.Media.Root, 0500); err != nil {
		t.Fatal(err)
	}
	pressureMember.hit(t, "POST", rec+"/uploads", intent("screenshots", "video/webm", pictures, 2087)).expect(t, 503)
	member.hit(t, "GET", delivery, nil).expect(t, 200)
	if err = os.Chmod(cfg.Media.Root, 0700); err != nil {
		t.Fatal(err)
	}
	head := mediaBinary(t, member.testBrowser, "HEAD", delivery, nil, nil).expect(t, 200)
	if len(head.raw) != 0 || head.header.Get("Content-Length") != strconv.Itoa(len(payload)) {
		t.Fatal("HEAD did not describe file without body")
	}
	for _, sample := range []struct {
		value string
		data  []byte
	}{{"bytes=0-9", payload[:10]}, {"bytes=10-", payload[10:]}, {"bytes=-11", payload[len(payload)-11:]}} {
		part := mediaBinary(t, member.testBrowser, "GET", delivery, nil, map[string]string{"Range": sample.value}).expect(t, 206)
		if !bytes.Equal(part.raw, sample.data) || part.header.Get("Content-Range") == "" {
			t.Fatal("range content differs")
		}
	}
	for _, value := range []string{"bytes=999999-", "bytes=3-1", "bytes=x-y", "bytes=0-1,3-4"} {
		mediaBinary(t, member.testBrowser, "GET", delivery, nil, map[string]string{"Range": value}).expect(t, 416)
	}
	owner.hit(t, "GET", delivery, nil).expect(t, 200)
	reviewer.hit(t, "GET", delivery, nil).expect(t, 200)
	reviewer.hit(t, "DELETE", delivery, action()).expect(t, 403)
	coordinator.hit(t, "GET", delivery, nil).expect(t, 404)
	outsider.hit(t, "GET", delivery, nil).expect(t, 404)
	makeBrowser(t, api.URL).hit(t, "GET", delivery, nil).expect(t, 401)
	owner.hit(t, "DELETE", w+"/reviewer-assignments/"+reviewer.id+"/"+member.id, nil).expect(t, 204)
	reviewer.hit(t, "GET", delivery, nil).expect(t, 404)
	owner.hit(t, "PUT", w+"/reviewer-assignments/"+reviewer.id+"/"+member.id, nil).expect(t, 204)
	owner.hit(t, "DELETE", w+"/members/"+member.id, nil).expect(t, 204)
	member.hit(t, "GET", delivery, nil).expect(t, 404)
	member.hit(t, "GET", fast, nil).expect(t, 404)
	owner.hit(t, "GET", delivery, nil).expect(t, 200)
	reviewer.hit(t, "GET", delivery, nil).expect(t, 404)
	dataPath := cfg.Media.Root + "/" + fastID + "/data"
	if err = os.Rename(dataPath, dataPath+".held"); err != nil {
		t.Fatal(err)
	}
	owner.hit(t, "GET", delivery, nil).expect(t, 503)
	if err = os.Rename(dataPath+".held", dataPath); err != nil {
		t.Fatal(err)
	}
	// Lifecycle: an already-open and reauthorized response retains its immutable
	// descriptor, while the tombstone fences every new request immediately.
	gate := newMediaDownloadGate()
	defer func() {
		select {
		case <-gate.release:
		default:
			close(gate.release)
		}
	}()
	download, err := http.NewRequestWithContext(t.Context(), "GET", api.URL+delivery, nil)
	if err != nil {
		t.Fatal(err)
	}
	download.AddCookie(&http.Cookie{Name: "screen_track_session", Value: owner.session()})
	downloadDone := make(chan struct{})
	go func() { defer close(downloadDone); handler.ServeHTTP(gate, download) }()
	select {
	case <-gate.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("download did not open")
	}
	deleteRequest := action()
	owner.hit(t, "DELETE", delivery, deleteRequest).expect(t, 204)
	owner.hit(t, "DELETE", delivery, deleteRequest).expect(t, 204)
	owner.hit(t, "GET", delivery, nil).expect(t, 404)
	owner.hit(t, "HEAD", delivery, nil).expect(t, 404)
	close(gate.release)
	select {
	case <-downloadDone:
	case <-time.After(5 * time.Second):
		t.Fatal("prior download failed to finish")
	}
	if gate.Code != 200 || !bytes.Equal(gate.Body.Bytes(), payload) {
		t.Fatal("deletion corrupted the already-open response")
	}
	mediaWait(t, func() bool {
		var state string
		_ = admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", fastID).Scan(&state)
		return state == "deleted"
	})
	if owner.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_playable"] != false {
		t.Fatal("deleted Both output stayed playable")
	}
	var audits int
	if err = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.audit_events WHERE action='media.deleted' AND target_id=$1", fastID).Scan(&audits); err != nil || audits != 1 {
		t.Fatal("deletion replay duplicated or lost audit")
	}
	// A real delayed River validation job for the retired generation is a no-op.
	stale := db.ScreenTrackMediaUpload{Generation: 1}
	_ = stale.ID.Scan(fastID)
	staleTx, err := admin.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err = uploads.Enqueue(t.Context(), staleTx, stale, "validate", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if err = staleTx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	var staleJob int64
	if err = admin.QueryRow(t.Context(), "SELECT max(id) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND args->>'operation'='validate'", fastID).Scan(&staleJob); err != nil {
		t.Fatal(err)
	}
	mediaWait(t, func() bool {
		var state string
		_ = admin.QueryRow(t.Context(), "SELECT state FROM screen_track_jobs.river_job WHERE id=$1", staleJob).Scan(&state)
		return state == "completed"
	})
	owner.hit(t, "GET", delivery, nil).expect(t, 404)
	if after := owner.hit(t, "GET", w+"/usage", nil).expect(t, 200).object(t); after["used_ms"] != usage["used_ms"] || after["reserved_ms"] != usage["reserved_ms"] {
		t.Fatal("media deletion changed time accounting")
	}
	// Recorder deletion races completion; neither valid ordering may resurrect bytes.
	ownRec := record(owner, "fast", "local_finalized")
	ownUpload := create(owner, ownRec, intent("fast", "video/mp4", payload, 2113))
	putAll(owner, ownUpload, payload)
	ownDelete := action()
	ownComplete := action()
	type operationResult struct {
		reply testReply
		err   error
	}
	operations := make(chan operationResult, 2)
	go func() {
		r, e := owner.request("POST", ownUpload+"/complete", testOrigin, ownComplete)
		operations <- operationResult{r, e}
	}()
	go func() {
		r, e := owner.request("DELETE", ownRec+"/media/fast", testOrigin, ownDelete)
		operations <- operationResult{r, e}
	}()
	for i := 0; i < 2; i++ {
		result := <-operations
		if result.err != nil {
			t.Fatal(result.err)
		}
		if result.reply.status != 204 && result.reply.status != 202 && result.reply.status != 409 {
			t.Fatalf("completion/deletion race status%d", result.reply.status)
		}
	}
	owner.hit(t, "DELETE", ownRec+"/media/fast", ownDelete).expect(t, 204)
	mediaWait(t, func() bool { return progress(owner, ownUpload)["state"] == "deleted" })
	owner.hit(t, "GET", ownRec+"/media/fast", nil).expect(t, 404)
	replacement := create(owner, ownRec, intent("fast", "video/mp4", payload, 2113))
	putAll(owner, replacement, payload)
	owner.hit(t, "POST", replacement+"/complete", action()).expect(t, 202)
	mediaWait(t, func() bool { return progress(owner, replacement)["state"] == "ready" })
	owner.hit(t, "DELETE", ownRec+"/media/fast", ownDelete).expect(t, 204)
	owner.hit(t, "GET", ownRec+"/media/fast", nil).expect(t, 200)

	ctx, cancelStop := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelStop()
	if err = runtime.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	stopped = true
	owner.hit(t, "GET", "/ready", nil).expect(t, 503)
	// Per-recorder slots are independent of active-time quota; cancellations keep
	// byte reservations until the durable cleanup worker has removed files.
	var capacityPaths []string
	for i := 0; i < 4; i++ {
		path := record(owner, "fast", "local_finalized")
		capacityPaths = append(capacityPaths, create(owner, path, intent("fast", "video/mp4", payload, 2113)))
	}
	extra := record(owner, "fast", "local_finalized")
	limited := owner.hit(t, "POST", extra+"/uploads", intent("fast", "video/mp4", payload, 2113)).expect(t, 429)
	if limited.header.Get("Retry-After") != "60" {
		t.Fatal("capacity limit lacks retry guidance")
	}
	for _, path := range capacityPaths {
		owner.hit(t, "POST", path+"/cancel", action()).expect(t, 204)
	}
	var held int64
	if err = admin.QueryRow(t.Context(), "SELECT coalesce(sum(staging_reserved_bytes),0) FROM screen_track.media_uploads WHERE account_id=$1 AND state='cancelled'", owner.id).Scan(&held); err != nil || held == 0 {
		t.Fatal("cancellation released bytes before cleanup")
	}
	runtime, err = media.StartWorker(t.Context(), cfg.Media, workerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	stopped = false
	mediaWait(t, func() bool {
		var held int64
		_ = admin.QueryRow(t.Context(), "SELECT coalesce(sum(staging_reserved_bytes),0) FROM screen_track.media_uploads WHERE account_id=$1 AND state='cancelled'", owner.id).Scan(&held)
		return held == 0
	})
	// Publication and physical staging release are separate durable milestones.
	// Await all earlier cleanup, including the replacement ready artifact: a
	// stopped worker may leave its valid cleanup job pending for the restart.
	mediaWait(t, func() bool {
		var remaining int64
		err := admin.QueryRow(t.Context(), "SELECT coalesce(sum(staging_reserved_bytes),0) FROM screen_track.media_uploads WHERE workspace_id=$1 AND state IN('ready','rejected','cancelled','deleting','deleted')", workspace).Scan(&remaining)
		return err == nil && remaining == 0
	})
	// A separate configured instance with the same private root/DB exercises the
	// aggregate byte admission boundary without changing running instance config.
	bounded := cfg
	bounded.Media.StagingBytes = 2*cfg.Media.MaxFileBytes + cfg.Media.ChunkBytes
	limitedService, err := media.NewService(t.Context(), bounded.Media, data.Pool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer limitedService.Close()
	limitedAPI := httptest.NewServer(New(bounded, data, provider, logger, limitedService))
	defer limitedAPI.Close()
	limitedOwner := owner
	limitedOwner.base = limitedAPI.URL
	huge := intent("fast", "video/mp4", payload, 2113)
	huge["total_bytes"] = cfg.Media.MaxFileBytes
	largeUpload := create(limitedOwner, extra, huge)
	another := record(owner, "fast", "local_finalized")
	limitedOwner.hit(t, "POST", another+"/uploads", intent("fast", "video/mp4", payload, 2113)).expect(t, 429)
	limitedOwner.hit(t, "POST", largeUpload+"/cancel", action()).expect(t, 204)
	ctx2, cancel2 := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel2()
	if err = runtime.Stop(ctx2); err != nil {
		t.Fatal(err)
	}
	stopped = true
}
