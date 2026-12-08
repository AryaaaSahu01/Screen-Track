package media

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLifecycleRootIdentityAndCapacity(t *testing.T) {
	root := filepath.Join(t.TempDir(), "private")
	storage, err := OpenStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	defer storage.Close()
	first, second := NewID().String(), NewID().String()
	if err = storage.EnsureIdentity(first, false); err != nil {
		t.Fatal("empty root identity missing", err)
	}
	if err = storage.EnsureIdentity(first, false); err != nil {
		t.Fatal("identity replay failed", err)
	}
	if err = storage.EnsureIdentity(second, true); err == nil {
		t.Fatal("another database adopted an identified root")
	}
	available, err := storage.FreeBytes()
	if err != nil || available <= 0 {
		t.Fatal("actual free-space probe unavailable", err)
	}
	if err = os.Chmod(root, 0500); err != nil {
		t.Fatal(err)
	}
	if err = storage.Health(); err == nil {
		t.Fatal("write-denied root called healthy")
	}
	if _, err = storage.FreeBytes(); err == nil {
		t.Fatal("allocation ignored permission failure")
	}
	if err = os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err = storage.Health(); err != nil {
		t.Fatal("permissions did not recover", err)
	}
	legacy := filepath.Join(t.TempDir(), "legacy")
	old, err := OpenStorage(legacy)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	sentinel := filepath.Join(legacy, "keep.txt")
	if err = os.WriteFile(sentinel, []byte("retained"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = old.EnsureIdentity(first, false); err == nil {
		t.Fatal("nonempty legacy root silently adopted")
	}
	if err = old.EnsureIdentity(first, true); err != nil {
		t.Fatal("explicit verified legacy adoption failed", err)
	}
	value, err := os.ReadFile(sentinel)
	if err != nil || string(value) != "retained" {
		t.Fatal("adoption changed existing data")
	}
	if err = os.Rename(root, root+"-held"); err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err = storage.Health(); err == nil {
		t.Fatal("replaced root path silently trusted")
	}
}
