package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"
)

func probeFixture(t *testing.T, name string) (*Storage, Object) {
	t.Helper()
	payload, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	storage, err := OpenStorage(t.TempDir() + "/private")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = storage.Close() })
	object := Object{ID: "11111111-1111-4111-8111-111111111111", Size: int64(len(payload)), SHA256: fmt.Sprintf("%x", sha256.Sum256(payload))}
	chunk := Chunk{Offset: 0, Length: object.Size, SHA256: object.SHA256}
	if err := storage.WriteChunk(t.Context(), object, chunk, bytes.NewReader(payload), false); err != nil {
		t.Fatal(err)
	}
	if err := storage.Assemble(t.Context(), object, []Chunk{chunk}); err != nil {
		t.Fatal(err)
	}
	return storage, object
}

// An absent/native-rejected probe, wrong codec/container or incorrect manifest
// must prevent publication. These checks use the actual installed executable.
func TestNativeProbeMetadata(t *testing.T) {
	binary := os.Getenv("MEDIA_FFPROBE")
	if binary == "" {
		binary = "/usr/local/bin/ffprobe"
	}
	probe := Probe{Executable: binary, Timeout: 5 * time.Second}
	if err := probe.CheckBinary(t.Context()); err != nil {
		t.Fatalf("required native ffprobe is unavailable: %v", err)
	}
	for _, test := range []struct {
		name, mime string
		duration   int64
	}{
		{"canvas-h264.mp4", "video/mp4", 2113}, {"canvas-vp9.webm", "video/webm", 2087},
	} {
		t.Run(test.name, func(t *testing.T) {
			storage, object := probeFixture(t, test.name)
			manifest := Manifest{Width: 64, Height: 48, DurationMS: test.duration}
			if err := probe.Check(t.Context(), storage, object, test.mime, manifest); err != nil {
				t.Fatal(err)
			}
			wrong := manifest
			wrong.Width = 128
			if err := probe.Check(t.Context(), storage, object, test.mime, wrong); !IsInvalidMedia(err) {
				t.Fatalf("wrong dimensions accepted: %v", err)
			}
			wrong = manifest
			wrong.DurationMS = 10_000
			if err := probe.Check(t.Context(), storage, object, test.mime, wrong); !IsInvalidMedia(err) {
				t.Fatalf("wrong duration accepted: %v", err)
			}
			if err := probe.Check(t.Context(), storage, object, "application/octet-stream", manifest); !IsInvalidMedia(err) {
				t.Fatalf("unsupported type accepted: %v", err)
			}
			cancelled, cancel := context.WithCancel(t.Context())
			cancel()
			if err := probe.Check(cancelled, storage, object, test.mime, manifest); !errors.Is(err, context.Canceled) {
				t.Fatalf("shutdown cancellation lost: %v", err)
			}
		})
	}
}
