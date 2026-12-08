package media

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/riverqueue/river"
)

func TestLifecycleAvailabilityAndRepairBudget(t *testing.T) {
	f := newLifecycleFixture(t)
	ready, _ := f.upload(t, "queued", true)
	if err := f.app.Storage.Assemble(t.Context(), ObjectFor(ready), []Chunk{{Length: ready.TotalBytes, SHA256: ready.Sha256}}); err != nil {
		t.Fatal(err)
	}
	worker := validationWorker{service: f.worker, probe: Probe{Executable: f.cfg.FFprobe, Timeout: f.cfg.ProbeTimeout}}
	job := &river.Job[JobArgs]{Args: JobArgs{UploadID: ready.ID.String(), Generation: 1, Operation: "validate"}}
	if err := worker.Work(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	original := filepath.Join(f.cfg.Root, ready.ID.String(), "data")
	held := filepath.Join(t.TempDir(), "retained-verified-fixture")
	if err := os.Rename(original, held); err != nil {
		t.Fatal(err)
	}
	if err := f.worker.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	current, err := db.New(f.owner).MediaUploadByID(t.Context(), ready.ID)
	if err != nil || current.State != "unavailable" || !current.ValidatedOnce || current.StorageReservedBytes == 0 {
		t.Fatal("missing ready bytes were not durably reported", err)
	}
	var playable bool
	if err = f.owner.QueryRow(t.Context(), "SELECT cloud_playable FROM screen_track.recordings WHERE id=$1", ready.RecordingID).Scan(&playable); err != nil || playable {
		t.Fatal("missing bytes remained playable", err)
	}
	if err = os.Rename(held, original); err != nil {
		t.Fatal(err)
	}
	restarted, err := NewService(t.Context(), f.cfg, f.worker.Pool, f.logger)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	if err = restarted.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	current, err = db.New(f.owner).MediaUploadByID(t.Context(), ready.ID)
	if err != nil || current.State != "ready" || current.Generation != 1 {
		t.Fatal("checksum-proven prior validation not recovered", err)
	}
	if err = restarted.Storage.Verify(t.Context(), ObjectFor(current)); err != nil {
		t.Fatal(err)
	}
	// Controlled queue-loss fixture: preserve cancelled job history, never erase it.
	// Each new missing-job recovery is durable and stops after the configured bound.
	lost, _ := f.upload(t, "queued", true)
	if err = f.app.Storage.Assemble(t.Context(), ObjectFor(lost), []Chunk{{Length: lost.TotalBytes, SHA256: lost.Sha256}}); err != nil {
		t.Fatal(err)
	}
	for attempt := int32(1); attempt <= 3; attempt++ {
		if err = restarted.ensureJob(t.Context(), lost, "validate", time.Time{}); err != nil {
			t.Fatal(err)
		}
		current, err = db.New(f.owner).MediaUploadByID(t.Context(), lost.ID)
		if err != nil || current.RepairAttempts != attempt {
			t.Fatal("missing-job recovery count incorrect", err)
		}
		if _, err = f.owner.Exec(t.Context(), "UPDATE screen_track_jobs.river_job SET state='cancelled',finalized_at=clock_timestamp() WHERE args->>'upload_id'=$1 AND state='available'", lost.ID.String()); err != nil {
			t.Fatal(err)
		}
	}
	if err = restarted.ensureJob(t.Context(), current, "validate", time.Time{}); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = f.owner.QueryRow(t.Context(), "SELECT count(*) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1", lost.ID.String()).Scan(&count); err != nil || count != 3 {
		t.Fatal("exhausted recovery silently re-enqueued", err)
	}
	current, _, err = restarted.action(t.Context(), current, "unavailable", "")
	if err != nil {
		t.Fatal(err)
	}
	current, changed, err := restarted.action(t.Context(), current, "reset_repair", "")
	if err != nil || !changed {
		t.Fatal("explicit repair reset unavailable", err)
	}
	if err = restarted.reconcileObject(t.Context(), current); err != nil {
		t.Fatal(err)
	}
	current, err = db.New(f.owner).MediaUploadByID(t.Context(), lost.ID)
	if err != nil || current.State != "queued" || current.RepairAttempts != 1 {
		t.Fatal("explicit repair did not atomically restore queue", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	found, err := restarted.hasJob(ctx, current, "validate")
	if err != nil || !found {
		t.Fatal("repair queue transition lacked durable job", err)
	}
}
