package media

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLifecycleOrphanRetryBudget(t *testing.T) {
	f := newLifecycleFixture(t)
	id := NewID()
	directory := filepath.Join(f.cfg.Root, id.String())
	if err := os.Mkdir(directory, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(directory, "data"), []byte("orphan retry fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(directory, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(directory, 0700)
	if err := f.worker.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond)
	for range 6 {
		if err := f.worker.Reconcile(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	var attempts int
	var blocked bool
	if err := f.owner.QueryRow(t.Context(), "SELECT cleanup_attempts,cleanup_blocked FROM screen_track.media_orphans WHERE id=$1", id).Scan(&attempts, &blocked); err != nil {
		t.Fatal("orphan retry budget missing", err)
	}
	if attempts != f.cfg.CleanupAttempts || !blocked {
		t.Fatal("orphan cleanup retries are not durably bounded")
	}
	if err := os.Chmod(directory, 0700); err != nil {
		t.Fatal(err)
	}
	if err := f.worker.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(directory); err != nil {
		t.Fatal("blocked orphan erased without operator reset")
	}
	if _, err := f.owner.Exec(t.Context(), "UPDATE screen_track.media_orphans SET cleanup_attempts=0,cleanup_blocked=false WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if err := f.worker.Reconcile(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(directory); !os.IsNotExist(err) {
		t.Fatal("explicit orphan repair failed", err)
	}
}
