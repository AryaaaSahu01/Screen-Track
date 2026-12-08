package media

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
)

func TestLifecycleWorkerHealthAndExpiry(t *testing.T) {
	f := newLifecycleFixture(t)
	binary, err := os.ReadFile(f.cfg.FFprobe)
	if err != nil {
		t.Fatal("fixture probe unavailable")
	}
	probe := filepath.Join(t.TempDir(), "ffprobe")
	if err = os.WriteFile(probe, binary, 0500); err != nil {
		t.Fatal(err)
	}
	f.cfg.FFprobe = probe
	f.cfg.ExpiryGrace = 2 * time.Second
	runtime, err := StartWorker(t.Context(), f.cfg, f.worker.Pool, f.logger)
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
	if err = f.app.Ready(t.Context()); err != nil {
		t.Fatal("healthy worker not ready", err)
	}
	if err = os.Chmod(f.cfg.Root, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(f.cfg.Root, 0700)
	if err = f.app.Ready(t.Context()); err == nil {
		t.Fatal("API readiness ignored inaccessible private root")
	}
	if err = runtime.heartbeat(t.Context()); !errors.Is(err, ErrStorageUnavailable) {
		t.Fatal("worker root health incorrectly ready", err)
	}
	if err = f.app.Ready(t.Context()); err == nil {
		t.Fatal("unhealthy worker heartbeat survived")
	}
	if err = os.Chmod(f.cfg.Root, 0700); err != nil {
		t.Fatal(err)
	}
	if err = runtime.heartbeat(t.Context()); err != nil {
		t.Fatal("worker did not recover")
	}
	u, _ := f.upload(t, "uploading", true)
	if _, err = f.owner.Exec(t.Context(), "UPDATE screen_track.media_uploads SET expires_at=clock_timestamp() WHERE id=$1", u.ID); err != nil {
		t.Fatal(err)
	}
	u, err = db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: u.ID, Generation: 1})
	if err != nil {
		t.Fatal(err)
	}
	if err = runtime.service.ensureJob(t.Context(), u, "expire", time.Time{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(150 * time.Millisecond)
	current, err := db.New(f.owner).WorkerMediaUpload(t.Context(), db.WorkerMediaUploadParams{ID: u.ID, Generation: 1})
	if err != nil || current.State != "uploading" {
		t.Fatal("expiry grace did not preserve resumable recording", err)
	}
	waitMedia(t, func() bool {
		var state string
		_ = f.owner.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", u.ID).Scan(&state)
		return state == "cancelled"
	})
	queued, _ := f.upload(t, "queued", true)
	if err = f.app.Storage.Assemble(t.Context(), ObjectFor(queued), []Chunk{{Length: queued.TotalBytes, SHA256: queued.Sha256}}); err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(probe, 0400); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(probe, 0500)
	if err = runtime.heartbeat(t.Context()); err == nil {
		t.Fatal("unusable probe left worker ready")
	}
	if err = f.app.Ready(t.Context()); err == nil {
		t.Fatal("unhealthy probe heartbeat survived")
	}
	var playable bool
	if err = f.owner.QueryRow(t.Context(), "SELECT cloud_playable FROM screen_track.recordings WHERE id=$1", queued.RecordingID).Scan(&playable); err != nil || playable {
		t.Fatal("unhealthy pending media is playable", err)
	}
	if err = os.Chmod(probe, 0500); err != nil {
		t.Fatal(err)
	}
	if err = runtime.heartbeat(t.Context()); err != nil {
		t.Fatal("restored native probe not healthy", err)
	}
	waitMedia(t, func() bool {
		var state string
		_ = f.owner.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", queued.ID).Scan(&state)
		return state == "ready"
	})
}

func TestLifecycleSanitizedEvents(t *testing.T) {
	var output bytes.Buffer
	service := &Service{logger: slog.New(slog.NewJSONHandler(&output, nil))}
	u := db.ScreenTrackMediaUpload{ID: NewID(), Generation: 2, State: "deleting"}
	service.Event("cleanup_failed", u, &os.PathError{Op: "remove", Path: "/private/credential-sentinel", Err: errors.New("cookie-secret-sentinel")})
	value := output.String()
	for _, forbidden := range []string{"credential-sentinel", "cookie-secret-sentinel", "/private/", "PathError"} {
		if strings.Contains(value, forbidden) {
			t.Fatal("operational log leaked private diagnostic")
		}
	}
	for _, required := range []string{"cleanup_failed", "upload_id", "generation", "deleting", "storage_unavailable"} {
		if !strings.Contains(value, required) {
			t.Fatal("structured field missing", required)
		}
	}
}
