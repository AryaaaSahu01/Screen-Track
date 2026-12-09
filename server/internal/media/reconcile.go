package media

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

func (s *Service) action(ctx context.Context, u db.ScreenTrackMediaUpload, action, code string) (db.ScreenTrackMediaUpload, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return u, false, err
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		_ = tx.Rollback(cleanup)
	}()
	if _, err = tx.Exec(ctx, "SET LOCAL statement_timeout='2500ms'; SET LOCAL lock_timeout='1500ms'"); err != nil {
		return u, false, err
	}
	q := db.New(tx)
	changed, err := q.WorkerMediaAction(ctx, db.WorkerMediaActionParams{PID: u.ID, PGeneration: u.Generation, PAction: action, PCode: code})
	if err != nil {
		return u, false, err
	}
	current, err := q.MediaUploadByID(ctx, u.ID)
	if err != nil {
		return u, false, err
	}
	if changed && action == "restore_queue" {
		if err = s.Enqueue(ctx, tx, current, "validate", time.Time{}); err != nil {
			return u, false, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return u, false, err
	}
	if changed {
		s.Event(action, current, nil)
	}
	return current, changed, nil
}
func (s *Service) hasJob(ctx context.Context, u db.ScreenTrackMediaUpload, operation string) (bool, error) {
	raw, err := json.Marshal(JobArgs{UploadID: u.ID.String(), Generation: u.Generation, Operation: operation})
	if err != nil {
		return false, err
	}
	// Fixed predicate and bound JSON only, no client SQL/flags. River owns its schema.
	params := river.NewJobListParams().Kinds(JobArgs{}.Kind()).Queues("media").First(1).
		States(rivertype.JobStateAvailable, rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled, rivertype.JobStatePending).
		Where("args @> @media_args::jsonb", river.NamedArgs{"media_args": string(raw)})
	query, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	result, err := s.Queue.JobList(query, params)
	if err != nil {
		return false, err
	}
	return len(result.Jobs) > 0, nil
}
func (s *Service) ensureJob(ctx context.Context, u db.ScreenTrackMediaUpload, operation string, at time.Time) error {
	found, err := s.hasJob(ctx, u, operation)
	if err != nil || found {
		return err
	}
	if operation == "cleanup" && u.CleanupBlocked {
		return nil
	}
	if operation == "validate" && u.RepairAttempts >= 3 {
		s.Event("recovery_exhausted", u, ErrStorageUnavailable)
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		_ = tx.Rollback(cleanup)
	}()
	if operation == "validate" {
		changed, err := db.New(tx).WorkerMediaAction(ctx, db.WorkerMediaActionParams{PID: u.ID, PGeneration: u.Generation, PAction: "recover_job"})
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
	}
	current, err := db.New(tx).WorkerMediaUpload(ctx, db.WorkerMediaUploadParams{ID: u.ID, Generation: u.Generation})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = s.Enqueue(ctx, tx, current, operation, at); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
func missingOrCorrupt(err error) bool {
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, ErrDigest) || errors.Is(err, ErrLength)
}

// Every sweep has bounded DB/filesystem pages and a finite lifetime. Per-upload
// locks exclude live writers, while the root iterator survives ticks, not crashes.
func (s *Service) Reconcile(ctx context.Context) error {
	s.maintenanceMu.Lock()
	defer s.maintenanceMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if err := s.Storage.Health(); err != nil {
		return err
	}
	if err := (Probe{Executable: s.Config.FFprobe, Timeout: s.Config.ProbeTimeout}).CheckBinary(ctx); err != nil {
		return ErrStorageUnavailable
	}
	if !s.recoveryCursor.Valid {
		s.recoveryCursor = pgtype.UUID{Valid: true}
	}
	query, stop := context.WithTimeout(ctx, 3*time.Second)
	rows, err := db.New(s.Pool).ListMediaRecovery(query, db.ListMediaRecoveryParams{AfterID: s.recoveryCursor, BatchSize: int32(s.Config.SweepBatch)})
	stop()
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		s.recoveryCursor = pgtype.UUID{Valid: true}
	}
	for _, u := range rows {
		if err := ctx.Err(); err != nil {
			return err
		}
		s.recoveryCursor = u.ID
		err := s.WithLock(ctx, u.ID.String(), func() error {
			query, stop := context.WithTimeout(ctx, 3*time.Second)
			current, err := db.New(s.Pool).MediaUploadByID(query, u.ID)
			stop()
			if err != nil {
				return err
			}
			if err = s.reconcileObject(ctx, current); err != nil {
				return err
			}
			return s.Storage.PruneTemporary(ctx, u.ID.String(), s.Config.TemporaryGrace)
		})
		if err != nil && !errors.Is(err, ErrBusy) {
			s.Event("reconcile_failed", u, err)
			if ctx.Err() != nil {
				return ctx.Err()
			}
		}
	}
	return s.scanRoot(ctx)
}
func (s *Service) reconcileChunks(ctx context.Context, u db.ScreenTrackMediaUpload, recover bool) (db.ScreenTrackMediaUpload, error) {
	query, stop := context.WithTimeout(ctx, 3*time.Second)
	chunks, err := db.New(s.Pool).AllMediaChunks(query, u.ID)
	stop()
	if err != nil {
		return u, err
	}
	if len(chunks) > 4096 {
		return u, ErrLength
	}
	var offset int64
	for _, chunk := range chunks {
		if chunk.ByteOffset != offset || chunk.LengthBytes != min(u.ChunkBytes, u.TotalBytes-offset) || offset >= u.TotalBytes {
			return u, ErrLength
		}
		err = s.Storage.VerifyChunk(ctx, u.ID.String(), Chunk{Offset: offset, Length: chunk.LengthBytes, SHA256: chunk.Sha256})
		if !chunk.Committed && errors.Is(err, os.ErrNotExist) {
			if offset != u.ReceivedBytes {
				return u, ErrLength
			}
			return u, nil
		}
		if err != nil {
			return u, err
		}
		if !chunk.Committed && recover {
			if offset != u.ReceivedBytes {
				return u, ErrLength
			}
			current, changed, err := s.action(ctx, u, "recover_chunk", strconv.FormatInt(offset, 10))
			if err != nil {
				return u, err
			}
			if !changed {
				return current, nil
			}
			u = current
		}
		offset += chunk.LengthBytes
	}
	if recover && offset != u.ReceivedBytes {
		return u, ErrLength
	}
	return u, nil
}
func (s *Service) reconcileObject(ctx context.Context, u db.ScreenTrackMediaUpload) error {
	object := ObjectFor(u)
	switch u.State {
	case "uploading":
		if time.Now().After(u.ExpiresAt.Time.Add(s.Config.ExpiryGrace)) {
			return s.ensureJob(ctx, u, "expire", time.Time{})
		}
		current, err := s.reconcileChunks(ctx, u, true)
		if missingOrCorrupt(err) {
			_, _, err = s.action(ctx, u, "unavailable", "")
			return err
		}
		if err != nil {
			return err
		}
		u = current
		if u.State != "uploading" {
			return nil
		}
		if u.ReceivedBytes == u.TotalBytes {
			err = s.Storage.Verify(ctx, object)
			if err == nil {
				s.Event("assembly_retained_for_completion_retry", u, nil)
			} else if !errors.Is(err, os.ErrNotExist) {
				if missingOrCorrupt(err) {
					_, _, err = s.action(ctx, u, "unavailable", "")
				}
				return err
			}
		}
		return s.ensureJob(ctx, u, "expire", u.ExpiresAt.Time.Add(s.Config.ExpiryGrace))
	case "queued":
		if active, err := s.hasJob(ctx, u, "validate"); err != nil || active {
			return err
		}
		if err := s.Storage.Verify(ctx, object); err != nil {
			if missingOrCorrupt(err) {
				_, _, err = s.action(ctx, u, "unavailable", "")
			}
			return err
		}
		return s.ensureJob(ctx, u, "validate", time.Time{})
	case "ready":
		if u.Representation == "encrypted_v1" {
			if err := s.VerifyEncrypted(ctx, u, false); err != nil {
				_, _, stateErr := s.action(ctx, u, "unavailable", "")
				if stateErr != nil {
					return stateErr
				}
				return err
			}
		}
		if err := s.Storage.Verify(ctx, object); err != nil {
			if missingOrCorrupt(err) {
				_, _, err = s.action(ctx, u, "unavailable", "")
			}
			return err
		}
		if u.StagingReservedBytes > 0 {
			return s.ensureJob(ctx, u, "cleanup", time.Time{})
		}
	case "unavailable":
		if u.RecoveryFrom == "uploading" {
			if _, err := s.reconcileChunks(ctx, u, false); err != nil {
				return err
			}
			current, changed, err := s.action(ctx, u, "restore_uploading", "")
			if err != nil {
				return err
			}
			if changed {
				return s.reconcileObject(ctx, current)
			}
			return nil
		}
		if err := s.Storage.Verify(ctx, object); err != nil {
			return err
		}
		if u.ValidatedOnce {
			if u.Representation == "encrypted_v1" {
				if err := s.VerifyEncrypted(ctx, u, false); err != nil {
					return err
				}
			}
			_, _, err := s.action(ctx, u, "restore_ready", "")
			return err
		}
		if u.RecoveryFrom == "queued" {
			_, _, err := s.action(ctx, u, "restore_queue", "")
			return err
		}
	case "deleting", "cancelled", "rejected":
		if u.CleanupBlocked {
			return nil
		}
		if u.State == "deleting" || u.StagingReservedBytes > 0 || u.StorageReservedBytes > 0 {
			at := time.Time{}
			if u.State == "rejected" {
				at = u.StateChangedAt.Time.Add(s.Config.FailureGrace)
			}
			return s.ensureJob(ctx, u, "cleanup", at)
		}
	}
	return nil
}
func (s *Service) scanRoot(ctx context.Context) error {
	if s.rootScan == nil {
		var err error
		s.rootScan, err = s.Storage.root.Open(".")
		if err != nil {
			return ErrStorageUnavailable
		}
	}
	entries, err := s.rootScan.ReadDir(s.Config.SweepBatch)
	if err != nil && !errors.Is(err, io.EOF) {
		return ErrStorageUnavailable
	}
	if errors.Is(err, io.EOF) || len(entries) == 0 {
		s.rootScan.Close()
		s.rootScan = nil
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		name := entry.Name()
		if !validID(name) || !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		id := pgtype.UUID{}
		_ = id.Scan(name)
		err := s.WithLock(ctx, name, func() error {
			query, stop := context.WithTimeout(ctx, 3*time.Second)
			u, err := db.New(s.Pool).MediaUploadByID(query, id)
			stop()
			if err == nil {
				if u.State == "deleted" && !u.CleanupBlocked {
					return s.ensureJob(ctx, u, "cleanup", time.Time{})
				}
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			query, stop = context.WithTimeout(ctx, 3*time.Second)
			seen, err := db.New(s.Pool).ObserveMediaOrphan(query, id)
			stop()
			if err != nil {
				return err
			}
			info, err := entry.Info()
			if err != nil {
				return ErrStorageUnavailable
			}
			if seen.CleanupBlocked || time.Since(seen.FirstSeenAt.Time) < s.Config.OrphanGrace || time.Since(info.ModTime()) < s.Config.OrphanGrace {
				return nil
			}
			return s.WithDiskLock(ctx, func() error {
				if err := s.Storage.Health(); err != nil {
					return err
				}
				query, stop := context.WithTimeout(ctx, 3*time.Second)
				found, err := db.New(s.Pool).AnyMediaUpload(query, id)
				stop()
				if err != nil {
					return err
				}
				if found {
					return nil
				}
				query, stop = context.WithTimeout(ctx, 3*time.Second)
				blocked, err := db.New(s.Pool).BeginMediaOrphanCleanup(query, db.BeginMediaOrphanCleanupParams{OrphanID: id, MaxAttempts: int32(s.Config.CleanupAttempts)})
				stop()
				if errors.Is(err, pgx.ErrNoRows) {
					return nil
				}
				if err != nil {
					return err
				}
				if blocked {
					s.Event("orphan_cleanup_blocked", db.ScreenTrackMediaUpload{ID: id}, ErrStorageUnavailable)
					return nil
				}
				if err = s.Storage.cleanup(Object{ID: name}, false); err != nil {
					return err
				}
				query, stop = context.WithTimeout(ctx, 3*time.Second)
				defer stop()
				if err = db.New(s.Pool).ForgetMediaOrphan(query, id); err != nil {
					return err
				}
				s.Event("orphan_removed", db.ScreenTrackMediaUpload{ID: id}, nil)
				return nil
			})
		})
		if err != nil && !errors.Is(err, ErrBusy) {
			s.Event("orphan_cleanup_failed", db.ScreenTrackMediaUpload{ID: id}, err)
		}
	}
	return nil
}

func (s *Storage) PruneTemporary(ctx context.Context, id string, grace time.Duration) error {
	return s.allocateSpace(ctx, 0, func() error {
		root, err := s.directory(id, false)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		defer root.Close()
		dir, err := root.Open(".")
		if err != nil {
			return err
		}
		defer dir.Close()
		count := 0
		for {
			entries, err := dir.ReadDir(64)
			for _, entry := range entries {
				count++
				if count > 8192 {
					return fmt.Errorf("temporary manifest exceeds bound")
				}
				name := entry.Name()
				known := name == "chunk.tmp" || name == "assemble.tmp" || strings.HasPrefix(name, "probe-") && validID(strings.TrimPrefix(name, "probe-"))
				if !known {
					continue
				}
				info, err := entry.Info()
				if err != nil {
					return err
				}
				if time.Since(info.ModTime()) < grace {
					continue
				}
				if ctx.Err() != nil {
					return ctx.Err()
				}
				budget := 8192 - count
				if err = checkRemoval(root, name, &budget, 0); err != nil {
					return err
				}
				count = 8192 - budget
				if err = root.RemoveAll(name); err != nil {
					return err
				}
			}
			if errors.Is(err, io.EOF) {
				return syncDirectory(root)
			}
			if err != nil {
				return err
			}
		}
	})
}
