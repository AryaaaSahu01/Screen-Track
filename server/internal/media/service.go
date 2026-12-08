package media

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5/pgtype"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

const QueueSchema = "screen_track_jobs"

type JobArgs struct {
	UploadID   string `json:"upload_id"`
	Generation int64  `json:"generation"`
	Operation  string `json:"operation"`
}

func (JobArgs) Kind() string { return "screen_track_media" }

type Service struct {
	Config         config.Media
	Storage        *Storage
	Pool           *pgxpool.Pool
	Queue          *river.Client[pgx.Tx]
	locks          *pgxpool.Pool
	disks          *pgxpool.Pool
	logger         *slog.Logger
	slots          chan struct{}
	maintenanceMu  sync.Mutex
	recoveryCursor pgtype.UUID
	rootScan       *os.File
}

func NewService(ctx context.Context, cfg config.Media, pool *pgxpool.Pool, logger *slog.Logger) (*Service, error) {
	if !cfg.Enabled() {
		return nil, nil
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	storage, err := OpenStorage(cfg.Root)
	if err != nil {
		return nil, errors.New("private media storage is unavailable")
	}
	lockConfig := pool.Config()
	lockConfig.MaxConns = int32(cfg.MaxTransfers)
	lockConfig.MinConns = 0
	lockConfig.ConnConfig.RuntimeParams["application_name"] = "screen-track-media-lock"
	locks, err := pgxpool.NewWithConfig(ctx, lockConfig)
	if err != nil {
		storage.Close()
		return nil, err
	}
	queue, err := river.NewClient(riverpgxv5.New(pool), &river.Config{Schema: QueueSchema, Logger: logger})
	if err != nil {
		locks.Close()
		storage.Close()
		return nil, err
	}
	diskConfig := pool.Config()
	diskConfig.MaxConns = 1
	diskConfig.MinConns = 0
	diskConfig.MinIdleConns = 0
	diskConfig.ConnConfig.RuntimeParams["application_name"] = "screen-track-media-allocation"
	disks, err := pgxpool.NewWithConfig(ctx, diskConfig)
	if err != nil {
		locks.Close()
		storage.Close()
		return nil, err
	}
	service := &Service{Config: cfg, Storage: storage, Pool: pool, Queue: queue, locks: locks, disks: disks, logger: logger, slots: make(chan struct{}, cfg.MaxTransfers)}
	query, cancel := context.WithTimeout(ctx, 3*time.Second)
	identity, err := db.New(pool).MediaStorageIdentity(query)
	cancel()
	if err == nil {
		err = service.WithDiskLock(ctx, func() error {
			query, cancel := context.WithTimeout(ctx, 3*time.Second)
			initialized, err := db.New(pool).MediaStoreInitialized(query)
			cancel()
			if err != nil {
				return err
			}
			if _, markerErr := storage.readIdentity(); initialized && errors.Is(markerErr, os.ErrNotExist) && !cfg.AdoptLegacyRoot {
				return errors.New("initialized media storage marker missing")
			}
			if err = storage.EnsureIdentity(identity.String(), cfg.AdoptLegacyRoot); err != nil {
				return err
			}
			query, cancel = context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			_, err = db.New(pool).InitializeMediaStore(query, identity)
			return err
		})
	}
	if err != nil {
		service.Close()
		return nil, errors.New("private media storage identity is not ready")
	}
	storage.allocation = func(ctx context.Context, extra int64, work func() error) error {
		return service.WithDiskLock(ctx, func() error {
			if err := storage.Health(); err != nil {
				return err
			}
			if extra > 0 {
				if err := service.CheckSpace(extra + (64 << 10)); err != nil {
					return err
				}
			}
			return work()
		})
	}
	return service, nil
}

func (s *Service) Close() {
	if s == nil {
		return
	}
	s.maintenanceMu.Lock()
	if s.rootScan != nil {
		_ = s.rootScan.Close()
		s.rootScan = nil
	}
	s.maintenanceMu.Unlock()
	s.locks.Close()
	s.disks.Close()
	_ = s.Storage.Close()
}

// This holds a bounded dedicated connection/session advisory lock, never a SQL transaction.
func (s *Service) WithLock(ctx context.Context, id string, work func() error) error {
	if !validID(id) {
		return ErrLength
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		return ErrBusy
	}
	acquire, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	conn, err := s.locks.Acquire(acquire)
	cancel()
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return ErrBusy
		}
		return err
	}
	defer conn.Release()
	var locked bool
	if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock(hashtextextended('screen-track:media:' || $1::text,0))", id).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return ErrBusy
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		var released bool
		err := conn.QueryRow(cleanup, "SELECT pg_advisory_unlock(hashtextextended('screen-track:media:' || $1::text,0))", id).Scan(&released)
		if err != nil || !released {
			_ = conn.Conn().Close(cleanup)
		}
	}()
	return work()
}

func (s *Service) Enqueue(ctx context.Context, tx pgx.Tx, u db.ScreenTrackMediaUpload, operation string, at time.Time) error {
	_, err := s.Queue.InsertTx(ctx, tx, JobArgs{UploadID: u.ID.String(), Generation: u.Generation, Operation: operation}, &river.InsertOpts{Queue: "media", MaxAttempts: 8, ScheduledAt: at})
	return err
}

func (s *Service) Ready(ctx context.Context) error {
	if err := s.Storage.Health(); err != nil {
		return ErrStorageUnavailable
	}
	ready, err := db.New(s.Pool).MediaWorkerReady(ctx)
	if err != nil {
		return err
	}
	if !ready {
		return errors.New("media worker is not ready")
	}
	return nil
}

func ObjectFor(u db.ScreenTrackMediaUpload) Object {
	return Object{ID: u.ID.String(), Size: u.TotalBytes, SHA256: u.Sha256}
}
