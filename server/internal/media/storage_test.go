package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateStorageRecovery(t *testing.T) {
	directory := filepath.Join(t.TempDir(), "private")
	storage, err := OpenStorage(directory)
	if err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("bounded media"), 200)
	object := Object{ID: NewID().String(), Size: int64(len(payload)), SHA256: fmt.Sprintf("%x", sha256.Sum256(payload))}
	split := 1024
	first := Chunk{Length: int64(split), SHA256: fmt.Sprintf("%x", sha256.Sum256(payload[:split]))}
	if err = storage.WriteChunk(t.Context(), object, first, bytes.NewReader(payload[:20]), false); !errors.Is(err, ErrLength) {
		t.Fatal("short body accepted", err)
	}
	if _, err = os.Stat(filepath.Join(directory, object.ID, chunkName(0))); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("partial chunk was published")
	}
	if err = storage.WriteChunk(t.Context(), object, first, bytes.NewReader(payload[:split]), false); err != nil {
		t.Fatal(err)
	}
	storage.Close()
	storage, err = OpenStorage(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer storage.Close()
	// Simulate filesystem publication before database acknowledgement: retry must
	// recover the existing bytes and cannot overwrite them with conflicting data.
	if err = storage.WriteChunk(t.Context(), object, first, bytes.NewReader(payload[:split]), false); err != nil {
		t.Fatal(err)
	}
	changed := bytes.Repeat([]byte("x"), split)
	if err = storage.WriteChunk(t.Context(), object, first, bytes.NewReader(changed), false); !errors.Is(err, ErrDigest) {
		t.Fatal("conflicting retry accepted")
	}
	rest := payload[split:]
	second := Chunk{Offset: int64(split), Length: int64(len(rest)), SHA256: fmt.Sprintf("%x", sha256.Sum256(rest))}
	if err = storage.WriteChunk(t.Context(), object, second, bytes.NewReader(rest), false); err != nil {
		t.Fatal(err)
	}
	if err = storage.Assemble(t.Context(), object, []Chunk{first, second}); err != nil {
		t.Fatal(err)
	}
	if err = storage.Assemble(t.Context(), object, []Chunk{first, second}); err != nil {
		t.Fatal("assembly recovery failed", err)
	}
	if err = storage.Seal(object); err != nil {
		t.Fatal(err)
	}
	if err = storage.Cleanup(object, true); err != nil {
		t.Fatal(err)
	}
	f, err := storage.Open(object)
	if err != nil {
		t.Fatal(err)
	}
	actual, err := io.ReadAll(f)
	f.Close()
	if err != nil || !bytes.Equal(actual, payload) {
		t.Fatal("cleanup changed ready bytes")
	}
	if err = storage.Cleanup(object, true); err != nil {
		t.Fatal("duplicate cleanup failed", err)
	}
	if err = storage.Cleanup(object, false); err != nil {
		t.Fatal(err)
	}
	if err = storage.Cleanup(object, false); err != nil {
		t.Fatal("duplicate deletion failed", err)
	}
	if _, err = os.Stat(filepath.Join(directory, object.ID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("cancelled object remains")
	}
}

func TestPrivateStorageBoundsAndConfinement(t *testing.T) {
	parent := t.TempDir()
	directory := filepath.Join(parent, "private")
	storage, err := OpenStorage(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer storage.Close()
	outside := filepath.Join(parent, "outside")
	if err = os.Mkdir(outside, 0700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(outside, "data")
	if err = os.WriteFile(target, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = OpenStorage("relative"); err == nil {
		t.Fatal("relative root accepted")
	}
	public := filepath.Join(parent, "public")
	if err = os.Mkdir(public, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err = OpenStorage(public); err == nil {
		t.Fatal("nonprivate root accepted")
	}
	link := filepath.Join(parent, "root-link")
	if err = os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	if _, err = OpenStorage(link); err == nil {
		t.Fatal("symlink root accepted")
	}
	object := Object{ID: NewID().String(), Size: 3, SHA256: fmt.Sprintf("%x", sha256.Sum256([]byte("abc")))}
	chunk := Chunk{Length: 3, SHA256: object.SHA256}
	for _, id := range []string{"../outside", "/outside", "bad", object.ID + "/../outside"} {
		bad := object
		bad.ID = id
		if err = storage.WriteChunk(t.Context(), bad, chunk, bytes.NewReader([]byte("abc")), false); err == nil {
			t.Fatal("untrusted path accepted")
		}
	}
	if err = os.Symlink(outside, filepath.Join(directory, object.ID)); err != nil {
		t.Fatal(err)
	}
	if _, err = storage.Open(object); err == nil {
		t.Fatal("symlink upload escaped")
	}
	os.Remove(filepath.Join(directory, object.ID))
	if err = os.Mkdir(filepath.Join(directory, object.ID), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(outside, filepath.Join(directory, object.ID, "chunks")); err != nil {
		t.Fatal(err)
	}
	if err = storage.WriteChunk(t.Context(), object, chunk, bytes.NewReader([]byte("abc")), false); err == nil {
		t.Fatal("symlink chunk directory escaped")
	}
	os.Remove(filepath.Join(directory, object.ID, "chunks"))
	if err = os.Symlink(target, filepath.Join(directory, object.ID, "data")); err != nil {
		t.Fatal(err)
	}
	if _, err = storage.Open(object); err == nil {
		t.Fatal("symlink delivery escaped")
	}
	actual, err := os.ReadFile(target)
	if err != nil || string(actual) != "untouched" {
		t.Fatal("outside bytes changed")
	}
	oversized := bytes.NewReader(bytes.Repeat([]byte("x"), 10000))
	if err = stream(t.Context(), io.Discard, oversized, 3, object.SHA256); !errors.Is(err, ErrLength) || oversized.Len() != 9996 {
		t.Fatal("stream did not stop at declared size+1")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err = stream(ctx, io.Discard, bytes.NewReader([]byte("abc")), 3, object.SHA256); !errors.Is(err, context.Canceled) {
		t.Fatal("stream ignored cancellation")
	}
	if err = storage.WriteChunk(t.Context(), object, Chunk{Offset: 1 << 40, Length: 1, SHA256: chunk.SHA256}, bytes.NewReader([]byte("a")), false); !errors.Is(err, ErrLength) {
		t.Fatal("sparse offset accepted")
	}
}
