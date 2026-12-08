package config

import (
	"path/filepath"
	"testing"
	"time"
)

func TestMediaLimits(t *testing.T) {
	base := DefaultMedia(filepath.Join(t.TempDir(), "private"))
	if err := base.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name   string
		change func(*Media)
	}{
		{"relative root", func(m *Media) { m.Root = "relative" }},
		{"filesystem root", func(m *Media) { m.Root = filepath.VolumeName(base.Root) + string(filepath.Separator) }},
		{"tiny chunk", func(m *Media) { m.ChunkBytes = 1 }},
		{"huge chunk", func(m *Media) { m.ChunkBytes = 9 << 20 }},
		{"oversize file", func(m *Media) { m.MaxFileBytes = 1<<30 + 1 }},
		{"sparse manifest", func(m *Media) { m.ChunkBytes = 1024; m.MaxFileBytes = 4097 * 1024 }},
		{"insufficient staging", func(m *Media) { m.StagingBytes = m.MaxFileBytes }},
		{"insufficient storage", func(m *Media) { m.StorageBytes = m.MaxFileBytes - 1 }},
		{"zero transfers", func(m *Media) { m.MaxTransfers = 0 }},
		{"zero account slots", func(m *Media) { m.MaxAccountUploads = 0 }},
		{"inverted global slots", func(m *Media) { m.MaxUploads = 1 }},
		{"zero workers", func(m *Media) { m.Workers = 0 }},
		{"unbounded delivery", func(m *Media) { m.DeliveryTimeout = 0 }},
		{"excessive probe", func(m *Media) { m.ProbeTimeout = 2 * time.Minute }},
		{"unbounded expiry", func(m *Media) { m.UploadTTL = 0 }},
	} {
		t.Run(test.name, func(t *testing.T) {
			cfg := base
			test.change(&cfg)
			if cfg.Validate() == nil {
				t.Fatal("unsafe media configuration accepted")
			}
		})
	}
}

func TestLoadMediaWorkerNoAPISecrets(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("MEDIA_ROOT", filepath.Join(t.TempDir(), "private"))
	t.Setenv("MEDIA_WORKER_DATABASE_URL", "postgres://screen_track_media_worker:local-test@localhost/screen_track_worker_test?sslmode=disable")
	t.Setenv("OIDC_CLIENT_SECRET", "")
	t.Setenv("OIDC_ISSUER", "")
	t.Setenv("DATABASE_URL", "")
	if _, err := LoadMediaWorker(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MEDIA_WORKER_DATABASE_URL", "postgres://screen_track_owner:local-test@localhost/screen_track_worker_test?sslmode=disable")
	if _, err := LoadMediaWorker(); err == nil {
		t.Fatal("worker accepted migration owner credentials")
	}
}
