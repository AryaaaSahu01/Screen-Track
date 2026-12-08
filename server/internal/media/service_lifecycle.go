package media

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
)

// Only managed capacity-changing IO takes this cross-process lock. Reads and
// downloads do not. A bounded lock connection is not a database transaction.
func (s *Service) WithDiskLock(ctx context.Context, work func() error) error {
	acquire, cancel := context.WithTimeout(ctx, time.Second)
	conn, err := s.disks.Acquire(acquire)
	if err != nil {
		cancel()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrBusy
	}
	defer conn.Release()
	_, err = conn.Exec(acquire, "SELECT pg_advisory_lock(hashtextextended('screen-track:media-allocation',0))")
	cancel()
	if err != nil {
		cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		_ = conn.Conn().Close(cleanup)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrBusy
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		var unlocked bool
		if err := conn.QueryRow(cleanup, "SELECT pg_advisory_unlock(hashtextextended('screen-track:media-allocation',0))").Scan(&unlocked); err != nil || !unlocked {
			_ = conn.Conn().Close(cleanup)
		}
	}()
	return work()
}
func (s *Service) CheckSpace(additional int64) error {
	if additional < 0 {
		return ErrLength
	}
	available, err := s.Storage.FreeBytes()
	if err != nil {
		return ErrStorageUnavailable
	}
	if additional > available-s.Config.MinFreeBytes {
		return ErrStoragePressure
	}
	return nil
}
func (s *Service) Event(event string, u db.ScreenTrackMediaUpload, err error) {
	level := slog.LevelInfo
	class := "none"
	if err != nil {
		level = slog.LevelWarn
		class = "storage_unavailable"
		if errors.Is(err, ErrCleanupBound) {
			class = "cleanup_bound"
		} else if errors.Is(err, ErrStoragePressure) {
			class = "storage_pressure"
		} else if errors.Is(err, ErrDigest) || errors.Is(err, ErrLength) {
			class = "checksum_mismatch"
		} else if errors.Is(err, ErrBusy) {
			class = "busy"
		}
	}
	s.logger.Log(context.Background(), level, "media operation", "event", event, "upload_id", u.ID.String(), "generation", u.Generation, "state", u.State, "error_class", class)
}
