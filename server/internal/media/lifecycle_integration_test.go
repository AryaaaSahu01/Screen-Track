package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/db/migrations"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestLifecycleCleanupGraceAndRetry(t *testing.T) {
	f := newLifecycleFixture(t)
	f.cfg.FailureGrace = 5 * time.Second
	rejected, _ := f.upload(t, "rejected", true)
	tx, err := f.owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err = f.app.Enqueue(t.Context(), tx, rejected, "cleanup", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	runtime, err := StartWorker(t.Context(), f.cfg, f.worker.Pool, f.logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = runtime.Stop(ctx)
	}()
	var snoozes int
	waitMedia(t, func() bool {
		var complete bool
		_ = f.owner.QueryRow(t.Context(), "SELECT coalesce((metadata->>'snoozes')::integer,0),state='completed' FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND args->>'operation'='cleanup' ORDER BY id DESC LIMIT 1", rejected.ID.String()).Scan(&snoozes, &complete)
		return snoozes > 0 || complete
	})
	if snoozes == 0 {
		t.Fatal("cleanup did not defer configured grace")
	}
	if time.Now().Before(rejected.StateChangedAt.Time.Add(f.cfg.FailureGrace)) {
		if _, err = os.Stat(filepath.Join(f.cfg.Root, rejected.ID.String())); err != nil {
			t.Fatal("failed artifact erased before grace")
		}
	}
	waitMedia(t, func() bool {
		u, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: rejected.ID, Generation: 1})
		return err == nil && u.StagingReservedBytes == 0 && u.StorageReservedBytes == 0
	})
	var finished time.Time
	waitMedia(t, func() bool {
		return f.owner.QueryRow(t.Context(), "SELECT finalized_at FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND state='completed' ORDER BY id DESC LIMIT 1", rejected.ID.String()).Scan(&finished) == nil
	})
	if err = f.owner.QueryRow(t.Context(), "SELECT finalized_at FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND state='completed' ORDER BY id DESC LIMIT 1", rejected.ID.String()).Scan(&finished); err != nil || finished.Before(rejected.StateChangedAt.Time.Add(f.cfg.FailureGrace)) {
		t.Fatal("cleanup completed before configured deadline", err)
	}
	blocked, _ := f.upload(t, "deleting", true)
	directory := filepath.Join(f.cfg.Root, blocked.ID.String())
	if err = os.Chmod(directory, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(directory, 0700) // restore fixture access even after a failed assertion
	tx, err = f.owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err = f.app.Enqueue(t.Context(), tx, blocked, "cleanup", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	// Lock contention consumes River attempts without consuming the durable
	// filesystem cleanup budget. Eight attempts can schedule 126s of backoff
	// (2+4+8+16+32+32+32); the generic20s condition timeout is not that contract.
	func() {
		deadline := time.NewTimer(150 * time.Second)
		defer deadline.Stop()
		tick := time.NewTicker(25 * time.Millisecond)
		defer tick.Stop()
		for {
			u, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: blocked.ID, Generation: 1})
			if err != nil {
				t.Fatal("cleanup state query failed", err)
			}
			if u.CleanupAttempts > int32(f.cfg.CleanupAttempts) || u.StorageReservedBytes == 0 {
				t.Fatal("failed cleanup exceeded budget or released capacity")
			}
			if u.CleanupBlocked {
				return
			}
			select {
			case <-tick.C:
			case <-deadline.C:
				t.Fatal("cleanup did not exhaust its budget within the bounded retry schedule")
			case <-t.Context().Done():
				t.Fatal("cleanup test context ended")
			}
		}
	}()
	current, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: blocked.ID, Generation: 1})
	if err != nil {
		t.Fatal(err)
	}
	if current.CleanupAttempts != int32(f.cfg.CleanupAttempts) || current.StorageReservedBytes == 0 {
		t.Fatal("failed cleanup exceeded budget or released capacity")
	}
	if err = os.Chmod(directory, 0700); err != nil {
		t.Fatal(err)
	}
	current, changed, err := f.worker.action(t.Context(), current, "reset_cleanup", "")
	if err != nil || !changed {
		t.Fatal("explicit operator repair reset failed", err)
	}
	if err = f.worker.ensureJob(t.Context(), current, "cleanup", time.Time{}); err != nil {
		t.Fatal(err)
	}
	waitMedia(t, func() bool {
		u, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: blocked.ID, Generation: 1})
		return err == nil && u.State == "deleted" && u.StorageReservedBytes == 0
	})
}

type lifecycleFixture struct {
	owner            *pgx.Conn
	app              *Service
	worker           *Service
	cfg              config.Media
	actor, workspace pgtype.UUID
	logger           *slog.Logger
}

func newLifecycleFixture(t *testing.T) *lifecycleFixture {
	t.Helper()
	ownerDSN, appDSN, workerDSN := os.Getenv("INTEGRATION_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_APP_DATABASE_URL"), os.Getenv("INTEGRATION_WORKER_DATABASE_URL")
	if ownerDSN == "" && appDSN == "" && workerDSN == "" {
		t.Skip("set all three isolated integration DSNs")
	}
	if ownerDSN == "" || appDSN == "" || workerDSN == "" {
		t.Fatal("all three integration roles required")
	}
	parsed, err := pgx.ParseConfig(ownerDSN)
	if err != nil || !strings.HasSuffix(parsed.Database, "_test") {
		t.Fatal("isolated database required")
	}
	owner, err := pgx.Connect(t.Context(), ownerDSN)
	if err != nil {
		t.Fatal("owner cannot connect")
	}
	t.Cleanup(func() { owner.Close(context.Background()) })
	if err = migrations.Run(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	appPool, err := pgxpool.New(t.Context(), appDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(appPool.Close)
	workerPool, err := pgxpool.New(t.Context(), workerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(workerPool.Close)
	cfg := config.DefaultMedia(filepath.Join(t.TempDir(), "private"))
	cfg.AdoptLegacyRoot = true // isolated fixtures intentionally use multiple roots per test DB
	cfg.ChunkBytes = 32768
	cfg.MaxFileBytes = 1 << 20
	cfg.StagingBytes = 64 << 20
	cfg.StorageBytes = 128 << 20
	cfg.MinFreeBytes = 1 << 20
	cfg.TemporaryGrace = time.Second
	cfg.OrphanGrace = time.Second
	cfg.SweepBatch = 64
	cfg.SweepInterval = 100 * time.Millisecond
	cfg.CleanupAttempts = 2
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	app, err := NewService(t.Context(), cfg, appPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	worker, err := NewService(t.Context(), cfg, workerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(worker.Close)
	fixture := &lifecycleFixture{owner: owner, app: app, worker: worker, cfg: cfg, logger: logger}
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.provision_account($1,$2,$3,$4,100000)", "https://lifecycle-fixture.invalid", NewID().String(), NewID().String()+"@example.test", "Lifecycle fixture").Scan(&fixture.actor); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.actor',$1,true)", fixture.actor.String()); err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.create_business($1,'Lifecycle fixture','UTC',100)", NewID()).Scan(&fixture.workspace); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	return fixture
}
func (f *lifecycleFixture) upload(t *testing.T, state string, committed bool) (db.ScreenTrackMediaUpload, []byte) {
	t.Helper()
	payload, err := os.ReadFile("testdata/canvas-h264.mp4")
	if err != nil {
		t.Fatal(err)
	}
	record, id := NewID(), NewID()
	digest := fmt.Sprintf("%x", sha256.Sum256(payload))
	size := int64(len(payload))
	received := int64(0)
	if committed {
		received = size
	}
	if _, err = f.owner.Exec(t.Context(), `INSERT INTO screen_track.recordings(workspace_id,id,account_id,capture_id,mode,status,started_at,reserved_until,max_active_ms,active_ms,closed_at,media_protection)
 VALUES($1,$2,$3,$4,'fast','local_finalized',clock_timestamp(),clock_timestamp()+interval '1 hour',2000,2000,clock_timestamp(),'legacy_plaintext')`, f.workspace, record, f.actor, NewID()); err != nil {
		t.Fatal(err)
	}
	if _, err = f.owner.Exec(t.Context(), `INSERT INTO screen_track.media_uploads(id,workspace_id,recording_id,account_id,request_id,artifact,content_type,total_bytes,sha256,manifest_width,manifest_height,manifest_duration_ms,chunk_bytes,received_bytes,state,staging_reserved_bytes,storage_reserved_bytes,expires_at)
 VALUES($1,$2,$3,$4,$5,'fast','video/mp4',$6,$7,64,48,2113,32768,$8,$9,$6::bigint*2+32768,$6,clock_timestamp()+interval '1 day')`, id, f.workspace, record, f.actor, NewID(), size, digest, received, state); err != nil {
		t.Fatal(err)
	}
	if _, err = f.owner.Exec(t.Context(), "INSERT INTO screen_track.media_chunks(upload_id,byte_offset,length_bytes,sha256,request_id,committed)VALUES($1,0,$2,$3,$4,$5)", id, size, digest, NewID(), committed); err != nil {
		t.Fatal(err)
	}
	u, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: id, Generation: 1})
	if err != nil {
		t.Fatal(err)
	}
	if err = f.app.Storage.WriteChunk(t.Context(), ObjectFor(u), Chunk{Length: size, SHA256: digest}, bytes.NewReader(payload), false); err != nil {
		t.Fatal(err)
	}
	return u, payload
}

func TestLifecycleRestartReconciliation(t *testing.T) {
	f := newLifecycleFixture(t)
	u, payload := f.upload(t, "uploading", false)
	orphan := NewID().String()
	orphanPath := filepath.Join(f.cfg.Root, orphan)
	if err := os.Mkdir(orphanPath, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(orphanPath, "data"), []byte("orphan fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.Mkdir(outside, 0700); err != nil {
		t.Fatal(err)
	}
	sentinel := filepath.Join(outside, "keep")
	os.WriteFile(sentinel, []byte("retained"), 0600)
	if err := os.Symlink(outside, filepath.Join(f.cfg.Root, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := f.worker.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	current, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: u.ID, Generation: 1})
	if err != nil {
		t.Fatal(err)
	}
	if current.ReceivedBytes != int64(len(payload)) || current.State != "uploading" {
		t.Fatal("matching pre-crash chunk was not recovered without publication")
	}
	if _, err = os.Stat(orphanPath); err != nil {
		t.Fatal("orphan deleted before confirmed grace")
	}
	// Store a redundant assembly before another restart. No accepted completion
	// receipt exists, so reconciliation must retain it for explicit client retry.
	if err = f.app.Storage.Assemble(t.Context(), ObjectFor(u), []Chunk{{Length: u.TotalBytes, SHA256: u.Sha256}}); err != nil {
		t.Fatal(err)
	}
	temporary := filepath.Join(f.cfg.Root, u.ID.String(), "assemble.tmp")
	os.WriteFile(temporary, []byte("incomplete temporary"), 0600)
	old := time.Now().Add(-2 * time.Second)
	os.Chtimes(temporary, old, old)
	timer := time.NewTimer(1100 * time.Millisecond)
	<-timer.C
	f.worker.Close()
	restarted, err := NewService(t.Context(), f.cfg, f.worker.Pool, f.logger)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	if err = restarted.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(orphanPath); !os.IsNotExist(err) {
		t.Fatal("confirmed orphan survived restart cleanup", err)
	}
	if _, err = os.Stat(temporary); !os.IsNotExist(err) {
		t.Fatal("stale temporary file survived", err)
	}
	if err = restarted.Storage.Verify(t.Context(), ObjectFor(u)); err != nil {
		t.Fatal("valid retained assembly changed", err)
	}
	if value, err := os.ReadFile(sentinel); err != nil || string(value) != "retained" {
		t.Fatal("cleanup escaped private root")
	}
	current, err = db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: u.ID, Generation: 1})
	if err != nil || current.State != "uploading" {
		t.Fatal("recovery invented completion")
	}
}
