package media

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestLifecycleMarkerCrashCleanup(t *testing.T) {
	s, err := OpenStorage(filepath.Join(t.TempDir(), "private"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	id := NewID().String()
	if err = s.EnsureIdentity(id, false); err != nil {
		t.Fatal(err)
	}
	// A real hard-link left between marker fsync and temporary-link unlink.
	if err = s.root.Link(".storage-id", ".storage-id.tmp"); err != nil {
		t.Fatal(err)
	}
	if err = s.EnsureIdentity(id, false); err != nil {
		t.Fatal(err)
	}
	if _, err = s.root.Lstat(".storage-id.tmp"); !os.IsNotExist(err) {
		t.Fatal("completed identity initialization retained its crash temporary")
	}
	if err = s.Health(); err != nil {
		t.Fatal("marker cleanup damaged identity")
	}
}

func TestLifecycleCleanupBound(t *testing.T) {
	s, err := OpenStorage(filepath.Join(t.TempDir(), "private"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	id := NewID().String()
	if err = s.root.Mkdir(id, 0700); err != nil {
		t.Fatal(err)
	}
	dir, err := s.root.OpenRoot(id)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	// Unexpected administrative garbage must be reported, not unboundedly walked.
	for i := 0; i < 8193; i++ {
		file, err := dir.OpenFile(fmt.Sprintf("unexpected-%05d", i), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			t.Fatal(err)
		}
		file.Close()
	}
	if err = s.Cleanup(Object{ID: id}, false); err == nil {
		t.Fatal("cleanup ignored bounded entry budget")
	}
	if _, err = dir.Stat("unexpected-00000"); err != nil {
		t.Fatal("unbounded object erased instead of reported", err)
	}
}
