package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(logger); err != nil {
		logger.Error("media worker stopped", "error", err)
		os.Exit(1)
	}
}
func run(logger *slog.Logger) error {
	cfg, err := config.LoadMediaWorker()
	if err != nil {
		return err
	}
	life, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	startup, cancel := context.WithTimeout(life, 15*time.Second)
	defer cancel()
	poolConfig, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return errors.New("invalid worker database configuration")
	}
	poolConfig.MaxConns = int32(cfg.Media.Workers + 6)
	poolConfig.ConnConfig.ConnectTimeout = 5 * time.Second
	poolConfig.ConnConfig.RuntimeParams["application_name"] = "screen-track-media-worker"
	poolConfig.ConnConfig.RuntimeParams["statement_timeout"] = "4500"
	poolConfig.ConnConfig.RuntimeParams["lock_timeout"] = "2500"
	poolConfig.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = "8000"
	poolConfig.ConnConfig.RuntimeParams["search_path"] = "pg_catalog"
	pool, err := pgxpool.NewWithConfig(startup, poolConfig)
	if err != nil {
		return errors.New("could not initialize worker database pool")
	}
	defer pool.Close()
	// Queue lifetime uses the process context, not the finite startup probe context.
	worker, err := media.StartWorker(life, cfg.Media, pool, logger)
	if err != nil {
		return err
	}
	cancel()
	logger.Info("private media worker ready")
	select {
	case <-life.Done():
	case <-worker.Stopped():
		stop()
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 22*time.Second)
	defer cancel()
	return worker.Stop(shutdown)
}
