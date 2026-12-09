package media

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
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

func waitMedia(t *testing.T, check func() bool) {
	t.Helper()
	deadline := time.NewTimer(20 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		if check() {
			return
		}
		select {
		case <-deadline.C:
			t.Fatal("media condition did not complete")
		case <-tick.C:
		case <-t.Context().Done():
			t.Fatal("test context ended")
		}
	}
}

// Real River/PG/native ffprobe; seeded rows are isolated queue-boundary fixtures,
// not a replacement for the authenticated HTTP acceptance suite.
func TestRiverMediaWorker(t *testing.T) {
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
	owner, err := pgx.Connect(t.Context(), ownerDSN)
	if err != nil {
		t.Fatal("owner cannot connect")
	}
	defer owner.Close(context.Background())
	if err := migrations.Run(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	app, err := pgxpool.New(t.Context(), appDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	workerPool, err := pgxpool.New(t.Context(), workerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer workerPool.Close()
	cfg := config.DefaultMedia(t.TempDir() + "/private")
	cfg.AdoptLegacyRoot = true // isolated fixtures intentionally use multiple roots per test DB

	cfg.MaxFileBytes = 1 << 20
	cfg.StagingBytes = 8 << 20
	cfg.StorageBytes = 16 << 20
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	service, err := NewService(t.Context(), cfg, app, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	// Global transfer slots bound separate upload IDs as well as same-ID locking.
	entered := make(chan struct{}, cfg.MaxTransfers)
	release := make(chan struct{})
	results := make(chan error, cfg.MaxTransfers)
	for i := 0; i < cfg.MaxTransfers; i++ {
		id := NewID().String()
		go func() {
			results <- service.WithLock(t.Context(), id, func() error { entered <- struct{}{}; <-release; return nil })
		}()
	}
	for i := 0; i < cfg.MaxTransfers; i++ {
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			close(release)
			t.Fatal("transfer slots did not start")
		}
	}
	if err := service.WithLock(t.Context(), NewID().String(), func() error { return nil }); !errors.Is(err, ErrBusy) {
		close(release)
		t.Fatal("unbounded concurrent filesystem operations")
	}
	close(release)
	for i := 0; i < cfg.MaxTransfers; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if runtime, err := StartWorker(t.Context(), cfg, app, logger); err == nil {
		_ = runtime.Stop(context.Background())
		t.Fatal("worker accepted API role")
	}
	var actor, workspace pgtype.UUID
	tx, err := owner.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.provision_account($1,$2,$3,$4,100000)", "https://media-fixture.invalid", NewID().String(), NewID().String()+"@example.test", "Media worker fixture").Scan(&actor); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.actor',$1,true)", actor.String()); err != nil {
		t.Fatal(err)
	}
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.create_business($1,'Worker fixture','UTC',100)", NewID()).Scan(&workspace); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	record := NewID()
	if _, err = owner.Exec(t.Context(), `INSERT INTO screen_track.recordings(workspace_id,id,account_id,capture_id,mode,status,started_at,reserved_until,max_active_ms,active_ms,closed_at,media_protection)
 VALUES($1,$2,$3,$4,'both','local_finalized',clock_timestamp(),clock_timestamp()+interval '1 hour',60000,60000,clock_timestamp(),'legacy_plaintext')`, workspace, record, actor, NewID()); err != nil {
		t.Fatal(err)
	}
	seed := func(artifact, file, mime string, duration int64, duplicate bool) db.ScreenTrackMediaUpload {
		t.Helper()
		storage, object := probeFixture(t, file)
		input, err := storage.Open(object)
		if err != nil {
			t.Fatal(err)
		}
		payload, err := io.ReadAll(input)
		input.Close()
		if err != nil {
			t.Fatal(err)
		}
		object.ID = NewID().String()
		chunk := Chunk{Length: object.Size, SHA256: object.SHA256}
		if err = service.Storage.WriteChunk(t.Context(), object, chunk, strings.NewReader(string(payload)), false); err != nil {
			t.Fatal(err)
		}
		if err = service.Storage.Assemble(t.Context(), object, []Chunk{chunk}); err != nil {
			t.Fatal(err)
		}
		id := pgtype.UUID{}
		_ = id.Scan(object.ID)
		var u db.ScreenTrackMediaUpload
		tx, err := owner.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if _, err = tx.Exec(t.Context(), `INSERT INTO screen_track.media_uploads(id,workspace_id,recording_id,account_id,request_id,artifact,content_type,total_bytes,sha256,manifest_width,manifest_height,manifest_duration_ms,chunk_bytes,received_bytes,state,staging_reserved_bytes,storage_reserved_bytes,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,64,48,$10,1024,$8,'queued',$8::bigint*2+1024,$8,clock_timestamp()+interval '1 day')`, id, workspace, record, actor, NewID(), artifact, mime, object.Size, object.SHA256, duration); err != nil {
			t.Fatal(err)
		}
		u, err = db.New(tx).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: id, Generation: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err = service.Enqueue(t.Context(), tx, u, "validate", time.Time{}); err != nil {
			t.Fatal(err)
		}
		if duplicate {
			if err = service.Enqueue(t.Context(), tx, u, "validate", time.Time{}); err != nil {
				t.Fatal(err)
			}
		}
		if err = tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		return u
	}
	first := seed("fast", "canvas-h264.mp4", "video/mp4", 2113, false)
	// Hold a real file aside to force an infrastructure retry, then restore it.
	dataPath := cfg.Root + "/" + first.ID.String() + "/data"
	if err = os.Rename(dataPath, dataPath+".held"); err != nil {
		t.Fatal(err)
	}
	runtime, err := StartWorker(t.Context(), cfg, workerPool, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := runtime.Stop(ctx); err != nil {
			t.Error(err)
		}
	}()
	waitMedia(t, func() bool {
		var attempts int
		_ = owner.QueryRow(t.Context(), "SELECT coalesce(max(attempt),0) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND state='retryable'", first.ID.String()).Scan(&attempts)
		return attempts >= 1
	})
	if err = os.Rename(dataPath+".held", dataPath); err != nil {
		t.Fatal(err)
	}
	waitMedia(t, func() bool {
		var state string
		_ = owner.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", first.ID).Scan(&state)
		return state == "ready"
	})
	var playable bool
	var active int64
	if err = owner.QueryRow(t.Context(), "SELECT cloud_playable,active_ms FROM screen_track.recordings WHERE workspace_id=$1 AND id=$2", workspace, record).Scan(&playable, &active); err != nil {
		t.Fatal(err)
	}
	if playable || active != 60000 {
		t.Fatal("one Both artifact must not publish the recording or recharge time")
	}
	second := seed("screenshots", "canvas-vp9.webm", "video/webm", 2087, true)
	waitMedia(t, func() bool {
		var state string
		_ = owner.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", second.ID).Scan(&state)
		return state == "ready"
	})
	waitMedia(t, func() bool {
		var stage int64
		_ = owner.QueryRow(t.Context(), "SELECT sum(staging_reserved_bytes) FROM screen_track.media_uploads WHERE id IN($1,$2)", first.ID, second.ID).Scan(&stage)
		return stage == 0
	})
	if err = owner.QueryRow(t.Context(), "SELECT cloud_playable,active_ms FROM screen_track.recordings WHERE workspace_id=$1 AND id=$2", workspace, record).Scan(&playable, &active); err != nil {
		t.Fatal(err)
	}
	if !playable || active != 60000 {
		t.Fatal("Both requires two ready outputs and exactly one original time charge")
	}
	// Worker credentials cannot mutate the recording table or read auth state.
	if _, err = workerPool.Exec(t.Context(), "UPDATE screen_track.recordings SET cloud_playable=true"); err == nil {
		t.Fatal("worker gained direct recording mutation")
	}
	if _, err = workerPool.Exec(t.Context(), "SELECT * FROM screen_track.sessions"); err == nil {
		t.Fatal("worker gained session access")
	}
	var attempts int
	if err = owner.QueryRow(t.Context(), "SELECT coalesce(max(attempt),0) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1", first.ID.String()).Scan(&attempts); err != nil {
		t.Fatal(err)
	}
	if attempts < 2 {
		t.Fatal("real retry did not execute")
	}
	// Obsolete jobs cannot turn cancelled generations back into ready data.
	_, err = db.New(workerPool).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: first.ID, Generation: 99})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("obsolete generation was visible")
	}
}
