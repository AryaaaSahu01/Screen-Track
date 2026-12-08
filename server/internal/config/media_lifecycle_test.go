package config

import (
	"testing"
	"time"
)

func TestMediaLifecycleConfiguration(t *testing.T) {
	m := DefaultMedia("/private/media")
	if m.MinFreeBytes != 1<<30 || m.TemporaryGrace != time.Hour || m.OrphanGrace != 24*time.Hour || m.SweepInterval != 30*time.Second || m.SweepBatch != 64 || m.CleanupAttempts != 8 || m.AdoptLegacyRoot {
		t.Fatal("lifecycle defaults missing or unsafe")
	}
	for _, test := range []struct {
		name   string
		mutate func(*MediaLifecycle)
	}{
		{"negative free", func(c *MediaLifecycle) { c.MinFreeBytes = -1 }},
		{"zero temp grace", func(c *MediaLifecycle) { c.TemporaryGrace = 0 }},
		{"zero orphan grace", func(c *MediaLifecycle) { c.OrphanGrace = 0 }},
		{"negative failure grace", func(c *MediaLifecycle) { c.FailureGrace = -time.Second }},
		{"unbounded scan", func(c *MediaLifecycle) { c.SweepBatch = 0 }},
		{"unbounded retries", func(c *MediaLifecycle) { c.CleanupAttempts = 0 }},
		{"fast spin", func(c *MediaLifecycle) { c.SweepInterval = time.Millisecond }},
	} {
		t.Run(test.name, func(t *testing.T) {
			c := m.MediaLifecycle
			test.mutate(&c)
			if c.Validate() == nil {
				t.Fatal("unsafe lifecycle config accepted")
			}
		})
	}
}
