package media

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/db/migrations"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

type WorkerRuntime struct {
	service         *Service
	client          *river.Client[pgx.Tx]
	cancel          context.CancelFunc
	heartbeatDone   chan struct{}
	maintenanceDone chan struct{}
	heartbeatID     pgtype.UUID
	stopOnce        sync.Once
	stopErr         error
}

type validationWorker struct {
	river.WorkerDefaults[JobArgs]
	service *Service
	probe   Probe
}

func StartWorker(ctx context.Context, cfg config.Media, pool *pgxpool.Pool, logger *slog.Logger) (*WorkerRuntime, error) {
	version, checksum := migrations.LatestVersion()
	var safe bool
	check, cancel := context.WithTimeout(ctx, 3*time.Second)
	err := pool.QueryRow(check, `SELECT current_user='screen_track_media_worker'
 AND NOT p.rolsuper AND NOT p.rolbypassrls AND NOT p.rolcreaterole AND NOT p.rolcreatedb AND NOT p.rolreplication
 AND NOT pg_has_role(current_user,'screen_track_owner','MEMBER')
 AND NOT pg_has_role(current_user,'screen_track_app','MEMBER')
 AND EXISTS(SELECT 1 FROM screen_track.schema_migrations WHERE version=$1 AND checksum=$2)
 FROM pg_catalog.pg_roles p WHERE p.rolname=current_user`, version, checksum).Scan(&safe)
	cancel()
	if err != nil || !safe {
		return nil, errors.New("media worker role or schema is not ready")
	}
	service, err := NewService(ctx, cfg, pool, logger)
	if err != nil {
		return nil, err
	}
	if service == nil {
		return nil, errors.New("private media storage is required")
	}
	probe := Probe{Executable: cfg.FFprobe, Timeout: cfg.ProbeTimeout}
	if err = probe.CheckBinary(ctx); err != nil {
		service.Close()
		return nil, err
	}
	workers := river.NewWorkers()
	river.AddWorker(workers, &validationWorker{service: service, probe: probe})
	client, err := river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema: QueueSchema, Logger: logger, Workers: workers,
		Queues:        map[string]river.QueueConfig{"media": {MaxWorkers: cfg.Workers}},
		FetchCooldown: 100 * time.Millisecond, FetchPollInterval: 250 * time.Millisecond, JobTimeout: 2 * time.Minute,
	})
	if err != nil {
		service.Close()
		return nil, err
	}
	service.Queue = client
	life, stop := context.WithCancel(ctx)
	if err = client.Start(life); err != nil {
		stop()
		service.Close()
		return nil, errors.New("could not start media queue")
	}
	runtime := &WorkerRuntime{service: service, client: client, cancel: stop, heartbeatDone: make(chan struct{}), maintenanceDone: make(chan struct{}), heartbeatID: NewID()}
	if err = runtime.heartbeat(life); err != nil {
		stop()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = client.StopAndCancel(shutdown)
		service.Close()
		return nil, errors.New("could not publish media worker readiness")
	}
	go func() {
		defer close(runtime.heartbeatDone)
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-life.Done():
				return
			case <-client.Stopped():
				return
			case <-ticker.C:
				if err := runtime.heartbeat(life); err != nil {
					logger.Error("media heartbeat unavailable", "event", "heartbeat_failed", "error_class", "storage_or_database")
				}
			}
		}
	}()
	go func() {
		defer close(runtime.maintenanceDone)
		ticker := time.NewTicker(cfg.SweepInterval)
		defer ticker.Stop()
		for {
			if err := service.Reconcile(life); err != nil && life.Err() == nil {
				logger.Warn("media maintenance unavailable", "event", "maintenance_failed", "error_class", "storage_or_database")
			}
			select {
			case <-life.Done():
				return
			case <-client.Stopped():
				return
			case <-ticker.C:
			}
		}
	}()
	return runtime, nil
}

func (r *WorkerRuntime) heartbeat(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	err := r.service.Storage.Health()
	if err == nil {
		err = (Probe{Executable: r.service.Config.FFprobe, Timeout: r.service.Config.ProbeTimeout}).CheckBinary(ctx)
	}
	select {
	case <-r.client.Stopped():
		err = ErrStorageUnavailable
	default:
	}
	if err != nil {
		cleanup, stop := context.WithTimeout(context.Background(), 2*time.Second)
		defer stop()
		_ = db.New(r.service.Pool).RemoveMediaWorkerHeartbeat(cleanup, r.heartbeatID)
		return ErrStorageUnavailable
	}
	return db.New(r.service.Pool).MediaWorkerHeartbeat(ctx, r.heartbeatID)
}

func (r *WorkerRuntime) Stopped() <-chan struct{} { return r.client.Stopped() }

func (r *WorkerRuntime) Stop(ctx context.Context) error {
	r.stopOnce.Do(func() {
		r.cancel()
		select {
		case <-r.heartbeatDone:
		case <-ctx.Done():
			r.stopErr = ctx.Err()
			return
		}
		select {
		case <-r.maintenanceDone:
		case <-ctx.Done():
			r.stopErr = ctx.Err()
			return
		}
		_ = db.New(r.service.Pool).RemoveMediaWorkerHeartbeat(ctx, r.heartbeatID)
		if err := r.client.StopAndCancel(ctx); err != nil {
			r.stopErr = err
			return
		}
		r.service.Close()
	})
	return r.stopErr
}

func (w *validationWorker) NextRetry(job *river.Job[JobArgs]) time.Time {
	return time.Now().Add(time.Duration(1<<min(job.Attempt, 5)) * time.Second)
}

// Only small, bounded SQL operations occur inside this transaction. Every state
// change that needs filesystem cleanup inserts that durable job in the same tx.
func (w *validationWorker) transition(ctx context.Context, u db.ScreenTrackMediaUpload, action, code string) (db.ScreenTrackMediaUpload, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	tx, err := w.service.Pool.Begin(ctx)
	if err != nil {
		return u, err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = tx.Rollback(cleanup)
	}()
	if _, err = tx.Exec(ctx, "SET LOCAL statement_timeout='2500ms'; SET LOCAL lock_timeout='1500ms'"); err != nil {
		return u, err
	}
	q := db.New(tx)
	changed, err := q.WorkerMediaAction(ctx, db.WorkerMediaActionParams{PID: u.ID, PGeneration: u.Generation, PAction: action, PCode: code})
	if err != nil {
		return u, err
	}
	generation := u.Generation
	if action == "expire" && changed {
		generation++
	}
	current, err := q.WorkerMediaUpload(ctx, db.WorkerMediaUploadParams{ID: u.ID, Generation: generation})
	if errors.Is(err, pgx.ErrNoRows) {
		return u, nil
	}
	if err != nil {
		return u, err
	}
	if (action == "publish" || action == "reject" || action == "expire") && (current.State == "ready" || current.State == "rejected" || current.State == "cancelled") {
		if err = w.service.Enqueue(ctx, tx, current, "cleanup", time.Time{}); err != nil {
			return u, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return u, err
	}
	if current.State != u.State || current.Generation != u.Generation {
		w.service.Event("state_changed", current, nil)
	}
	return current, nil
}

func (w *validationWorker) cleanup(ctx context.Context, u db.ScreenTrackMediaUpload) error {
	if u.State != "ready" && u.State != "rejected" && u.State != "cancelled" && u.State != "deleting" && u.State != "deleted" {
		return nil
	}
	if u.State == "ready" && u.StagingReservedBytes == 0 {
		return nil
	}
	if (u.State == "rejected" || u.State == "cancelled") && u.StagingReservedBytes == 0 && u.StorageReservedBytes == 0 {
		return nil
	}
	if u.State == "deleted" {
		if _, err := w.service.Storage.root.Lstat(u.ID.String()); errors.Is(err, os.ErrNotExist) {
			return nil
		}
	}
	if u.State == "rejected" {
		if remaining := time.Until(u.StateChangedAt.Time.Add(w.service.Config.FailureGrace)); remaining > 0 {
			return river.JobSnooze(remaining)
		}
	}
	current, changed, err := w.service.action(ctx, u, "begin_cleanup", strconv.Itoa(w.service.Config.CleanupAttempts))
	if err != nil {
		return err
	}
	if current.Generation != u.Generation {
		return nil
	}
	if !changed {
		w.service.Event("cleanup_blocked", current, ErrStorageUnavailable)
		return river.JobCancel(errors.New("cleanup retry budget exhausted; operator repair required"))
	}
	keep := u.State == "ready"
	if err = w.service.Storage.Cleanup(ObjectFor(u), keep); err != nil {
		w.service.Event("cleanup_failed", current, err)
		return ErrStorageUnavailable
	}
	action := "release_all"
	if keep {
		action = "release_stage"
	}
	_, _, err = w.service.action(ctx, current, action, "")
	return err
}

func (w *validationWorker) Work(ctx context.Context, job *river.Job[JobArgs]) error {
	args := job.Args
	if !validID(args.UploadID) || args.Generation < 1 {
		return river.JobCancel(errors.New("invalid media job identifier"))
	}
	if args.Operation != "validate" && args.Operation != "cleanup" && args.Operation != "expire" {
		return river.JobCancel(errors.New("invalid media job operation"))
	}
	return w.service.WithLock(ctx, args.UploadID, func() error {
		if err := w.service.Storage.Health(); err != nil {
			return err
		}
		id := pgtype.UUID{}
		_ = id.Scan(args.UploadID)
		query, cancel := context.WithTimeout(ctx, 3*time.Second)
		u, err := db.New(w.service.Pool).WorkerMediaUpload(query, db.WorkerMediaUploadParams{ID: id, Generation: args.Generation})
		cancel()
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return errors.New("media job state unavailable")
		}
		if args.Operation == "expire" {
			if u.State != "uploading" {
				return nil
			}
			if remaining := time.Until(u.ExpiresAt.Time.Add(w.service.Config.ExpiryGrace)); remaining > 0 {
				return river.JobSnooze(remaining)
			}
			_, err = w.transition(ctx, u, "expire", "")
			return err
		}
		if u.State == "ready" || u.State == "cancelled" || u.State == "rejected" || u.State == "deleting" || u.State == "deleted" {
			return w.cleanup(ctx, u)
		}
		if args.Operation != "validate" || u.State != "queued" {
			return nil
		}
		if u.Representation == "plaintext" {
			if err := w.probe.CheckBinary(ctx); err != nil {
				return ErrStorageUnavailable
			}
		}
		object := ObjectFor(u)
		err = w.service.Storage.Verify(ctx, object)
		if err == nil {
			if u.Representation == "encrypted_v1" {
				err = w.service.VerifyEncrypted(ctx, u, true)
			} else {
				err = w.probe.Check(ctx, w.service.Storage, object, u.ContentType, Manifest{Width: u.ManifestWidth, Height: u.ManifestHeight, DurationMS: u.ManifestDurationMs})
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			code := ""
			switch {
			case errors.Is(err, ErrDigest), errors.Is(err, ErrLength):
				_, err = w.transition(ctx, u, "unavailable", "")
				return err
			case errors.Is(err, ErrEncryptedClaim):
				code = "invalid_signature"
			case errors.Is(err, ErrSignerRevoked):
				code = "signing_key_revoked"
			case IsInvalidMedia(err):
				code = "invalid_media"
			case job.Attempt >= job.MaxAttempts:
				_, err = w.transition(ctx, u, "unavailable", "")
				return err
			}
			if code == "" {
				return errors.New("media validation temporarily unavailable")
			}
			_, err = w.transition(ctx, u, "reject", code)
			return err
		}
		if err := w.service.Storage.Health(); err != nil {
			return err
		}
		if u.Representation == "plaintext" {
			if err := w.probe.CheckBinary(ctx); err != nil {
				return ErrStorageUnavailable
			}
		}
		if err = w.service.Storage.Seal(object); err != nil {
			return errors.New("validated media publication unavailable")
		}
		_, err = w.transition(ctx, u, "publish", "")
		return err
	})
}
