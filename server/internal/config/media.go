package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Media struct {
	MediaLifecycle
	Root                                                                     string
	ChunkBytes, MaxFileBytes, StagingBytes, StorageBytes                     int64
	MaxAccountUploads, MaxUploads, MaxTransfers, Workers                     int
	UploadTimeout, CompleteTimeout, DeliveryTimeout, ProbeTimeout, UploadTTL time.Duration
	FFprobe                                                                  string
}

func DefaultMedia(root string) Media {
	return Media{MediaLifecycle: DefaultMediaLifecycle(), Root: root, ChunkBytes: 4 << 20, MaxFileBytes: 1 << 30, StagingBytes: 8 << 30, StorageBytes: 64 << 30,
		MaxAccountUploads: 4, MaxUploads: 16, MaxTransfers: 4, Workers: 2,
		UploadTimeout: time.Minute, CompleteTimeout: 2 * time.Minute, DeliveryTimeout: 5 * time.Minute,
		ProbeTimeout: 30 * time.Second, UploadTTL: 24 * time.Hour, FFprobe: "/usr/local/bin/ffprobe"}
}

func (m Media) Enabled() bool { return m.Root != "" }

func (m Media) Validate() error {
	if !filepath.IsAbs(m.Root) || filepath.Clean(m.Root) == filepath.VolumeName(m.Root)+string(os.PathSeparator) {
		return fmt.Errorf("MEDIA_ROOT must be an absolute private directory, not a filesystem root")
	}
	if m.ChunkBytes < 1024 || m.ChunkBytes > 8<<20 || m.MaxFileBytes < 1 || m.MaxFileBytes > 1<<30 || m.MaxFileBytes > m.ChunkBytes*4096 {
		return fmt.Errorf("media chunk/file limits are invalid")
	}
	if m.StagingBytes < 2*m.MaxFileBytes+m.ChunkBytes || m.StorageBytes < m.MaxFileBytes || m.StagingBytes > 1<<40 || m.StorageBytes > 10<<40 {
		return fmt.Errorf("media byte budgets must cover a complete artifact and its bounded staging")
	}
	if m.MaxAccountUploads < 1 || m.MaxUploads < m.MaxAccountUploads || m.MaxUploads > 256 || m.MaxTransfers < 1 || m.MaxTransfers > 32 || m.Workers < 1 || m.Workers > 8 {
		return fmt.Errorf("media concurrency limits are invalid")
	}
	for _, d := range []time.Duration{m.UploadTimeout, m.CompleteTimeout, m.DeliveryTimeout, m.ProbeTimeout} {
		if d < time.Second || d > 10*time.Minute {
			return fmt.Errorf("media operations require finite timeouts between1s and10m")
		}
	}
	if m.ProbeTimeout > time.Minute {
		return fmt.Errorf("native probe timeout must not exceed1 minute")
	}
	if m.UploadTTL < time.Minute || m.UploadTTL > 7*24*time.Hour {
		return fmt.Errorf("media upload expiry must be between1 minute and7 days")
	}
	return m.MediaLifecycle.Validate()
}

func LoadMedia() (Media, error) {
	root := strings.TrimSpace(os.Getenv("MEDIA_ROOT"))
	if root == "" {
		return Media{}, nil
	}
	m := DefaultMedia(root)
	settings := []struct {
		name  string
		value *int64
	}{
		{"MEDIA_CHUNK_BYTES", &m.ChunkBytes}, {"MEDIA_MAX_FILE_BYTES", &m.MaxFileBytes},
		{"MEDIA_MAX_STAGING_BYTES", &m.StagingBytes}, {"MEDIA_MAX_STORAGE_BYTES", &m.StorageBytes},
	}
	for _, setting := range settings {
		if raw := os.Getenv(setting.name); raw != "" {
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil {
				return m, fmt.Errorf("%s must be an integer", setting.name)
			}
			*setting.value = n
		}
	}
	for _, setting := range []struct {
		name  string
		value *int
	}{
		{"MEDIA_MAX_ACCOUNT_UPLOADS", &m.MaxAccountUploads}, {"MEDIA_MAX_UPLOADS", &m.MaxUploads},
		{"MEDIA_MAX_TRANSFERS", &m.MaxTransfers}, {"MEDIA_WORKERS", &m.Workers},
	} {
		if raw := os.Getenv(setting.name); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil {
				return m, fmt.Errorf("%s must be an integer", setting.name)
			}
			*setting.value = n
		}
	}
	if raw := strings.TrimSpace(os.Getenv("MEDIA_FFPROBE")); raw != "" {
		m.FFprobe = raw
	}
	lifecycle, err := LoadMediaLifecycle()
	if err != nil {
		return m, err
	}
	m.MediaLifecycle = lifecycle
	return m, m.Validate()
}

type MediaWorker struct {
	Media       Media
	DatabaseURL string
}

func LoadMediaWorker() (MediaWorker, error) {
	var result MediaWorker
	production, err := Production()
	if err != nil {
		return result, err
	}
	result.Media, err = LoadMedia()
	if err != nil {
		return result, err
	}
	if !result.Media.Enabled() {
		return result, fmt.Errorf("MEDIA_ROOT is required for the media worker")
	}
	if !filepath.IsAbs(result.Media.FFprobe) {
		return result, fmt.Errorf("MEDIA_FFPROBE must be an absolute controlled executable path")
	}
	result.DatabaseURL, err = DatabaseURL("MEDIA_WORKER_DATABASE_URL", "screen_track_media_worker", production)
	return result, err
}
