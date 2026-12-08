package config

import (
	"testing"
	"time"
)

func TestMediaLifecycleEnvironment(t *testing.T) {
	names := []string{"MEDIA_MIN_FREE_BYTES", "MEDIA_EXPIRY_GRACE", "MEDIA_FAILURE_GRACE", "MEDIA_TEMPORARY_GRACE", "MEDIA_ORPHAN_GRACE", "MEDIA_SWEEP_INTERVAL", "MEDIA_SWEEP_BATCH", "MEDIA_CLEANUP_ATTEMPTS", "MEDIA_ADOPT_LEGACY_ROOT"}
	for _, name := range names {
		t.Setenv(name, "")
	}
	values := map[string]string{"MEDIA_MIN_FREE_BYTES": "2097152", "MEDIA_EXPIRY_GRACE": "2m", "MEDIA_FAILURE_GRACE": "3m", "MEDIA_TEMPORARY_GRACE": "4m", "MEDIA_ORPHAN_GRACE": "5m", "MEDIA_SWEEP_INTERVAL": "1s", "MEDIA_SWEEP_BATCH": "16", "MEDIA_CLEANUP_ATTEMPTS": "4", "MEDIA_ADOPT_LEGACY_ROOT": "true"}
	for name, value := range values {
		t.Setenv(name, value)
	}
	m, err := LoadMediaLifecycle()
	if err != nil || m.MinFreeBytes != 2<<20 || m.ExpiryGrace != 2*time.Minute || m.FailureGrace != 3*time.Minute || m.TemporaryGrace != 4*time.Minute || m.OrphanGrace != 5*time.Minute || m.SweepInterval != time.Second || m.SweepBatch != 16 || m.CleanupAttempts != 4 || !m.AdoptLegacyRoot {
		t.Fatal("lifecycle environment not honored", err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			t.Setenv(name, "invalid")
			if _, err := LoadMediaLifecycle(); err == nil {
				t.Fatal("invalid lifecycle environment accepted")
			}
		})
	}
}
