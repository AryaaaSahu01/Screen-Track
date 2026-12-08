package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type MediaLifecycle struct {
	MinFreeBytes                                                          int64
	ExpiryGrace, FailureGrace, TemporaryGrace, OrphanGrace, SweepInterval time.Duration
	SweepBatch, CleanupAttempts                                           int
	AdoptLegacyRoot                                                       bool
}

func DefaultMediaLifecycle() MediaLifecycle {
	return MediaLifecycle{MinFreeBytes: 1 << 30, TemporaryGrace: time.Hour, OrphanGrace: 24 * time.Hour, SweepInterval: 30 * time.Second, SweepBatch: 64, CleanupAttempts: 8}
}
func (m MediaLifecycle) Validate() error {
	if m.MinFreeBytes < 1<<20 || m.MinFreeBytes > 1<<50 {
		return fmt.Errorf("MEDIA_MIN_FREE_BYTES must preserve at least1MiB and at most1PiB")
	}
	for _, grace := range []time.Duration{m.ExpiryGrace, m.FailureGrace} {
		if grace < 0 || grace > 30*24*time.Hour {
			return fmt.Errorf("expiry/failure grace must be between0 and30days")
		}
	}
	for _, grace := range []time.Duration{m.TemporaryGrace, m.OrphanGrace} {
		if grace < time.Second || grace > 30*24*time.Hour {
			return fmt.Errorf("temporary/orphan grace must be between1s and30days")
		}
	}
	if m.SweepInterval < 100*time.Millisecond || m.SweepInterval > time.Hour || m.SweepBatch < 1 || m.SweepBatch > 256 || m.CleanupAttempts < 1 || m.CleanupAttempts > 32 {
		return fmt.Errorf("media sweep/retry bounds are invalid")
	}
	return nil
}
func LoadMediaLifecycle() (MediaLifecycle, error) {
	result := DefaultMediaLifecycle()
	if raw := os.Getenv("MEDIA_MIN_FREE_BYTES"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return result, fmt.Errorf("MEDIA_MIN_FREE_BYTES must be an integer")
		}
		result.MinFreeBytes = n
	}
	for _, entry := range []struct {
		name  string
		value *time.Duration
	}{
		{"MEDIA_EXPIRY_GRACE", &result.ExpiryGrace}, {"MEDIA_FAILURE_GRACE", &result.FailureGrace},
		{"MEDIA_TEMPORARY_GRACE", &result.TemporaryGrace}, {"MEDIA_ORPHAN_GRACE", &result.OrphanGrace}, {"MEDIA_SWEEP_INTERVAL", &result.SweepInterval},
	} {
		if raw := os.Getenv(entry.name); raw != "" {
			value, err := time.ParseDuration(raw)
			if err != nil {
				return result, fmt.Errorf("%s must be a duration", entry.name)
			}
			*entry.value = value
		}
	}
	for _, entry := range []struct {
		name  string
		value *int
	}{{"MEDIA_SWEEP_BATCH", &result.SweepBatch}, {"MEDIA_CLEANUP_ATTEMPTS", &result.CleanupAttempts}} {
		if raw := os.Getenv(entry.name); raw != "" {
			value, err := strconv.Atoi(raw)
			if err != nil {
				return result, fmt.Errorf("%s must be an integer", entry.name)
			}
			*entry.value = value
		}
	}
	if raw := strings.TrimSpace(os.Getenv("MEDIA_ADOPT_LEGACY_ROOT")); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return result, fmt.Errorf("MEDIA_ADOPT_LEGACY_ROOT must be a boolean")
		}
		result.AdoptLegacyRoot = value
	}
	return result, result.Validate()
}
