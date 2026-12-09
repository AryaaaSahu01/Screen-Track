package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// The host harness runs real native pg_dump/pg_restore and exact tar filesystem
// backup only after this test has stopped ALL participating source writers.
// No credentials/session values cross the non-secret control-file boundary.
func TestMediaBackupRestore(t *testing.T) {
	sourceOwner, sourceApp, sourceWorker := os.Getenv("INTEGRATION_BACKUP_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_BACKUP_APP_DATABASE_URL"), os.Getenv("INTEGRATION_BACKUP_WORKER_DATABASE_URL")
	targetOwner, targetApp, targetWorker := os.Getenv("INTEGRATION_RESTORE_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_RESTORE_APP_DATABASE_URL"), os.Getenv("INTEGRATION_RESTORE_WORKER_DATABASE_URL")
	control, root := os.Getenv("INTEGRATION_RESTORE_CONTROL"), os.Getenv("INTEGRATION_RESTORE_ROOT")
	if sourceOwner == "" && os.Getenv("INTEGRATION_OWNER_DATABASE_URL") == "" {
		t.Skip("isolated PostgreSQL and restore harness required")
	}
	sourceCfg, e1 := pgx.ParseConfig(sourceOwner)
	targetCfg, e2 := pgx.ParseConfig(targetOwner)
	if e1 != nil || e2 != nil || !strings.HasSuffix(sourceCfg.Database, "_test") || !strings.HasSuffix(targetCfg.Database, "_test") || sourceCfg.Database == targetCfg.Database || sourceApp == "" || sourceWorker == "" || targetApp == "" || targetWorker == "" || control == "" || !filepath.IsAbs(root) {
		t.Fatal("new isolated backup/restore resources and control harness required")
	}
	admin, err := pgx.Connect(t.Context(), sourceOwner)
	if err != nil {
		t.Fatal("backup source connection")
	}
	if err = migrations.Run(t.Context(), admin); err != nil {
		t.Fatal(err)
	}
	data, err := store.Open(t.Context(), sourceApp, 8)
	if err != nil {
		t.Fatal(err)
	}
	workerPool, err := pgxpool.New(t.Context(), sourceWorker)
	if err != nil {
		t.Fatal(err)
	}
	issuer := newTestIssuer(t)
	cfg := config.Config{Origin: testOrigin, OIDCIssuer: issuer.server.URL, OIDCClientID: testClientID, OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR, AdmissionLimit: 20, BusinessLimit: 5, MemberLimit: 10, MonthlyActiveLimitMS: 100000, MaxSessionActiveMS: 10000, MaxOpenReservations: 3, SessionTTL: time.Hour, CaptureLeaseTTL: time.Minute, ReservationTTL: time.Hour}
	cfg.Media = config.DefaultMedia(filepath.Join(root, "source"))
	cfg.Media.MinFreeBytes = 1 << 20
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	provider, err := identity.Open(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	uploads, err := media.NewService(t.Context(), cfg.Media, data.Pool, logger)
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(New(cfg, data, provider, logger, uploads))
	sourceClosed := false
	defer func() {
		if !sourceClosed {
			api.Close()
			uploads.Close()
			workerPool.Close()
			data.Pool.Close()
			admin.Close(context.Background())
		}
	}()
	runtime, err := media.StartWorker(t.Context(), cfg.Media, workerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	workerStopped := false
	defer func() {
		if !workerStopped {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = runtime.Stop(ctx)
		}
	}()
	run := testUUID()
	recorder := makeBrowser(t, api.URL).login(t, issuer, "restore-recorder-"+run, "restore-"+run+"@example.test")
	outsider := makeBrowser(t, api.URL).login(t, issuer, "restore-outsider-"+run, "restore-other-"+run+"@example.test")
	workspace := recorder.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Isolated backup acceptance", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	rec := "/api/v1/workspaces/" + workspace + "/recordings/" + testUUID()
	capture := testUUID()
	recorder.hit(t, "PUT", rec+"/capture", map[string]any{"capture_id": capture, "mode": "fast", "max_active_ms": 10000}).expect(t, 201)
	recorder.hit(t, "PUT", rec+"/finish", map[string]any{"capture_id": capture, "status": "local_finalized", "active_ms": 2000}).expect(t, 200)
	markLegacyRecording(t, admin, rec) // retain the original pre-migration plaintext restore fixture
	payload, err := os.ReadFile("../media/testdata/canvas-h264.mp4")
	if err != nil {
		t.Fatal(err)
	}
	intent := map[string]any{"request_id": testUUID(), "artifact": "fast", "content_type": "video/mp4", "total_bytes": len(payload), "sha256": mediaHash(payload), "manifest": map[string]any{"width": 64, "height": 48, "duration_ms": 2113}}
	upload := rec + "/uploads/" + recorder.hit(t, "POST", rec+"/uploads", intent).expect(t, 201).object(t)["id"].(string)
	mediaBinary(t, recorder.testBrowser, "PUT", upload+"/chunks/0", payload, mediaChunkHeaders(testUUID(), payload)).expect(t, 204)
	recorder.hit(t, "POST", upload+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	mediaWait(t, func() bool {
		return recorder.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_playable"] == true
	})

	// A second, newly created recording exercises ciphertext and public signing
	// identity in the same real quiesced PostgreSQL+media snapshot as legacy video.
	encryptedFixture := &encryptionFixture{admin: admin, worker: workerPool, uploads: uploads, cfg: cfg, api: api, issuer: issuer}
	public, key := enrollFixtureKey(t, encryptedFixture, recorder)
	encryptedRec, encryptedWorkspace := encryptedRecord(t, recorder, "fast")
	encryptedDescriptor, encryptedBytes, _ := encryptedFixtureArtifact(t, recorder, encryptedWorkspace, encryptedRec, "fast", public, key)
	encryptedID := recorder.hit(t, "POST", encryptedRec+"/encrypted-uploads", encryptedIntent(encryptedDescriptor)).expect(t, 201).object(t)["id"].(string)
	encryptedPath := encryptedRec + "/uploads/" + encryptedID
	mediaBinary(t, recorder.testBrowser, "PUT", encryptedPath+"/chunks/0", encryptedBytes, mediaChunkHeaders(testUUID(), encryptedBytes)).expect(t, 204)
	recorder.hit(t, "POST", encryptedPath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	mediaWait(t, func() bool {
		return recorder.hit(t, "GET", encryptedRec, nil).expect(t, 200).object(t)["cloud_available"] == true
	})
	if recorder.hit(t, "GET", encryptedRec, nil).expect(t, 200).object(t)["cloud_playable"] != false {
		t.Fatal("encrypted source mislabeled playable")
	}

	var sourceSHA, sourceState, sourceMarker, ledger string
	var active int64
	uploadID := upload[strings.LastIndex(upload, "/")+1:]
	mediaWait(t, func() bool {
		var reserved int64
		_ = admin.QueryRow(t.Context(), "SELECT staging_reserved_bytes FROM screen_track.media_uploads WHERE id=$1", uploadID).Scan(&reserved)
		return reserved == 0
	})
	if err = admin.QueryRow(t.Context(), "SELECT sha256,state FROM screen_track.media_uploads WHERE id=$1", uploadID).Scan(&sourceSHA, &sourceState); err != nil {
		t.Fatal(err)
	}
	if err = admin.QueryRow(t.Context(), "SELECT storage_id::text FROM screen_track.media_store_identity").Scan(&sourceMarker); err != nil {
		t.Fatal(err)
	}
	if err = admin.QueryRow(t.Context(), "SELECT active_ms FROM screen_track.recordings WHERE id=$1", rec[strings.LastIndex(rec, "/")+1:]).Scan(&active); err != nil {
		t.Fatal(err)
	}
	if err = admin.QueryRow(t.Context(), "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM screen_track.schema_migrations").Scan(&ledger); err != nil {
		t.Fatal(err)
	}
	if sourceSHA != mediaHash(payload) || sourceState != "ready" || active != 2000 {
		t.Fatal("source verification failed")
	}
	if !bytes.Equal(mediaBinary(t, recorder.testBrowser, "GET", rec+"/media/fast", nil, nil).expect(t, 200).raw, payload) {
		t.Fatal("source delivery differs")
	}
	outsider.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404)
	// Quiesce: close listener, stop River + reconciler, close all service/pool/owner
	// connections. The host additionally asserts zero source DB connections.
	api.Close()
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Stop(stop)
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	workerStopped = true
	uploads.Close()
	workerPool.Close()
	data.Pool.Close()
	admin.Close(context.Background())
	sourceClosed = true
	if err = os.WriteFile(filepath.Join(control, "ready"), []byte("writers_stopped\n"), 0600); err != nil {
		t.Fatal(err)
	}
	deadline := time.NewTimer(90 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	waiting := true
	for waiting {
		if _, err = os.Stat(filepath.Join(control, "restored")); err == nil {
			break
		}
		select {
		case <-tick.C:
		case <-deadline.C:
			t.Fatal("native backup/restore harness did not finish")
		case <-t.Context().Done():
			t.Fatal("restore context ended")
		}
	}
	restoredAdmin, err := pgx.Connect(t.Context(), targetOwner)
	if err != nil {
		t.Fatal("restored owner connection")
	}
	defer restoredAdmin.Close(context.Background())
	if err = migrations.Run(t.Context(), restoredAdmin); err != nil {
		t.Fatal("restored ledger mismatch", err)
	}
	var restoredLedger, marker string
	if err = restoredAdmin.QueryRow(t.Context(), "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM screen_track.schema_migrations").Scan(&restoredLedger); err != nil || restoredLedger != ledger {
		t.Fatal("restore changed migration history", err)
	}
	if err = restoredAdmin.QueryRow(t.Context(), "SELECT storage_id::text FROM screen_track.media_store_identity").Scan(&marker); err != nil || marker != sourceMarker {
		t.Fatal("DB storage identity changed", err)
	}
	restoredData, err := store.Open(t.Context(), targetApp, 8)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredData.Pool.Close()
	restoredWorkerPool, err := pgxpool.New(t.Context(), targetWorker)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredWorkerPool.Close()
	restoredCfg := cfg
	restoredCfg.Media.Root = filepath.Join(root, "target")
	// No adoption escape: initialized DB must reject an empty wrong replacement.
	wrong := restoredCfg.Media
	wrong.Root = t.TempDir()
	if accidental, err := media.NewService(t.Context(), wrong, restoredData.Pool, logger); err == nil {
		accidental.Close()
		t.Fatal("initialized DB accepted wrong empty storage root")
	}
	restoredUploads, err := media.NewService(t.Context(), restoredCfg.Media, restoredData.Pool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredUploads.Close()
	restoredRuntime, err := media.StartWorker(t.Context(), restoredCfg.Media, restoredWorkerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := restoredRuntime.Stop(ctx); err != nil {
			t.Error(err)
		}
	}()
	restoredAPI := httptest.NewServer(New(restoredCfg, restoredData, provider, logger, restoredUploads))
	defer restoredAPI.Close()
	recorder.base = restoredAPI.URL
	outsider.base = restoredAPI.URL
	if recorder.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)["id"] != recorder.id {
		t.Fatal("restored session changed account")
	}
	details := recorder.hit(t, "GET", rec, nil).expect(t, 200).object(t)
	if details["cloud_playable"] != true || details["status"] != "local_finalized" || details["active_ms"] != float64(2000) {
		t.Fatal("restored metadata/accounting mismatch")
	}
	u, err := db.New(restoredWorkerPool).MediaUploadByID(t.Context(), parseRestoreUUID(t, uploadID))
	if err != nil || u.Sha256 != sourceSHA || u.State != "ready" {
		t.Fatal("restored media metadata mismatch", err)
	}
	if err = restoredUploads.Storage.Verify(t.Context(), media.ObjectFor(u)); err != nil {
		t.Fatal("restored private bytes checksum", err)
	}
	full := mediaBinary(t, recorder.testBrowser, "GET", rec+"/media/fast", nil, nil).expect(t, 200)
	if !bytes.Equal(full.raw, payload) || mediaHash(full.raw) != sourceSHA {
		t.Fatal("restored HTTP SHA/bytes differ")
	}
	if len(mediaBinary(t, recorder.testBrowser, "HEAD", rec+"/media/fast", nil, nil).expect(t, 200).raw) != 0 {
		t.Fatal("restored HEAD body")
	}
	if !bytes.Equal(mediaBinary(t, recorder.testBrowser, "GET", rec+"/media/fast", nil, map[string]string{"Range": "bytes=3-9"}).expect(t, 206).raw, payload[3:10]) {
		t.Fatal("restored range mismatch")
	}
	mediaBinary(t, recorder.testBrowser, "GET", rec+"/media/fast", nil, map[string]string{"Range": fmt.Sprintf("bytes=%d-", len(payload))}).expect(t, 416)
	outsider.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404)
	makeBrowser(t, restoredAPI.URL).hit(t, "GET", rec+"/media/fast", nil).expect(t, 401)
	recorder.hit(t, "GET", "/ready", nil).expect(t, 200)
	if err = restoredAdmin.QueryRow(t.Context(), "SELECT active_ms FROM screen_track.recordings WHERE id=$1", rec[strings.LastIndex(rec, "/")+1:]).Scan(&active); err != nil || active != 2000 {
		t.Fatal("restore recharged recorded time", err)
	}

	encryptedUpload, err := db.New(restoredWorkerPool).MediaUploadByID(t.Context(), parseRestoreUUID(t, encryptedID))
	if err != nil || encryptedUpload.Representation != "encrypted_v1" || encryptedUpload.Verification != "ciphertext_signature" || encryptedUpload.State != "ready" {
		t.Fatal("encrypted restored state", err)
	}
	encryptedPublic, err := db.New(restoredWorkerPool).GetMediaEncryption(t.Context(), encryptedUpload.ID)
	if err != nil {
		t.Fatal("restored signing identity", err)
	}
	if _, err = media.VerifyEncryption(encryptedUpload, encryptedPublic, false); err != nil {
		t.Fatal("restored public signature/context", err)
	}
	encryptedFull := mediaBinary(t, recorder.testBrowser, "GET", encryptedRec+"/media/fast", nil, nil).expect(t, 200)
	if !bytes.Equal(encryptedFull.raw, encryptedBytes) || mediaHash(encryptedFull.raw) != encryptedDescriptor.CiphertextSHA256 {
		t.Fatal("encrypted restored checksum/delivery")
	}
	if len(mediaBinary(t, recorder.testBrowser, "HEAD", encryptedRec+"/media/fast", nil, nil).expect(t, 200).raw) != 0 {
		t.Fatal("encrypted restore HEAD body")
	}
	if !bytes.Equal(mediaBinary(t, recorder.testBrowser, "GET", encryptedRec+"/media/fast", nil, map[string]string{"Range": "bytes=3-19"}).expect(t, 206).raw, encryptedBytes[3:20]) {
		t.Fatal("encrypted restored range")
	}
	recorder.hit(t, "GET", encryptedRec+"/media/fast/encryption", nil).expect(t, 200)
	outsider.hit(t, "GET", encryptedRec+"/media/fast", nil).expect(t, 404)
	makeBrowser(t, restoredAPI.URL).hit(t, "GET", encryptedRec+"/media/fast", nil).expect(t, 401)
	encryptedDetails := recorder.hit(t, "GET", encryptedRec, nil).expect(t, 200).object(t)
	if encryptedDetails["active_ms"] != float64(2000) || encryptedDetails["cloud_available"] != true || encryptedDetails["cloud_playable"] != false {
		t.Fatal("encrypted restore changed quota/availability")
	}
	t.Log("encrypted native restore: public signer + bound signature, exact ciphertext SHA, GET/HEAD/ranges, private access and unchanged quota; server performs no decryption")

	t.Log("quiesced native PostgreSQL+media restore: ledger, identity, persisted session, authorized metadata, SHA-256, GET/HEAD/range, outsider404, anonymous401 and unchanged active_ms verified")
}

func parseRestoreUUID(t *testing.T, value string) pgtype.UUID {
	t.Helper()
	var id pgtype.UUID
	if id.Scan(value) != nil {
		t.Fatal("fixture UUID invalid")
	}
	return id
}
