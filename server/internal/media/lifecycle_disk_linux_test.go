//go:build linux

package media

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestLifecyclePhysicalDiskPressure(t *testing.T) {
	// Docker's existing IPC tmpfs is bounded independently from user disks. Refuse
	// to fill any unbounded/non-tmpfs filesystem; only a newly created child is used.
	var mount syscall.Statfs_t
	if err := syscall.Statfs("/dev/shm", &mount); err != nil || mount.Type != 0x01021994 || uint64(mount.Bsize)*mount.Blocks > 256<<20 || uint64(mount.Bsize)*mount.Bavail < 8<<20 {
		t.Fatal("bounded isolated tmpfs required")
	}
	parent, err := os.MkdirTemp("/dev/shm", "screen-track-lifecycle-pressure-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(parent)
	f := newLifecycleFixture(t)
	cfg := f.cfg
	cfg.Root = filepath.Join(parent, "private")
	a, err := NewService(t.Context(), cfg, f.app.Pool, f.logger)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	b, err := NewService(t.Context(), cfg, f.app.Pool, f.logger)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	payload := bytes.Repeat([]byte("p"), 256<<10)
	digest := fmt.Sprintf("%x", sha256.Sum256(payload))
	filler, err := os.OpenFile(filepath.Join(parent, "pressure.bin"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer filler.Close()
	target := cfg.MinFreeBytes + (512 << 10)
	block := make([]byte, 32<<10)
	for {
		free, err := a.Storage.FreeBytes()
		if err != nil {
			t.Fatal(err)
		}
		if free <= target {
			break
		}
		n := min(int64(len(block)), free-target)
		if _, err = filler.Write(block[:int(n)]); err != nil {
			t.Fatal(err)
		}
	}
	if err = filler.Sync(); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	start := make(chan struct{})
	for _, service := range []*Service{a, b} {
		go func() {
			<-start
			id := NewID().String()
			results <- service.WithLock(t.Context(), id, func() error {
				return service.Storage.WriteChunk(t.Context(), Object{ID: id, Size: int64(len(payload)), SHA256: digest}, Chunk{Length: int64(len(payload)), SHA256: digest}, bytes.NewReader(payload), false)
			})
		}()
	}
	close(start)
	success, pressure := 0, 0
	for i := 0; i < 2; i++ {
		err := <-results
		switch {
		case err == nil:
			success++
		case errors.Is(err, ErrStoragePressure):
			pressure++
		default:
			t.Fatalf("unexpected allocation result: %v", err)
		}
	}
	if success != 1 || pressure != 1 {
		t.Fatalf("concurrent reservations overcommitted tmpfs: success%d pressure%d", success, pressure)
	}
	free, err := a.Storage.FreeBytes()
	if err != nil || free < cfg.MinFreeBytes {
		t.Fatal("minimum actual free margin was consumed")
	}
	if err = os.Chmod(cfg.Root, 0500); err != nil {
		t.Fatal(err)
	}
	if err = a.CheckSpace(1); !errors.Is(err, ErrStorageUnavailable) {
		t.Fatal("permissions misclassified as invalid input")
	}
	if err = os.Chmod(cfg.Root, 0700); err != nil {
		t.Fatal(err)
	}
	if err = a.CheckSpace(0); err != nil {
		t.Fatal("storage did not recover after permissions restored", err)
	}
}
