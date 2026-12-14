package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Test-only hard process exits at real persisted boundaries. These are controlled
// post-authorization phase fixtures, not replacements for authenticated HTTP tests.
func TestLifecycleCrashChild(t *testing.T) {
	phase := os.Getenv("SCREEN_TRACK_CRASH_PHASE")
	if phase == "" {
		return
	}
	var cfg config.Media
	if json.Unmarshal([]byte(os.Getenv("SCREEN_TRACK_CRASH_CONFIG")), &cfg) != nil {
		t.Fatal("child config invalid")
	}
	id := pgtype.UUID{}
	if id.Scan(os.Getenv("SCREEN_TRACK_CRASH_ID")) != nil {
		t.Fatal("child id invalid")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	wp, err := pgxpool.New(ctx, os.Getenv("INTEGRATION_WORKER_DATABASE_URL"))
	if err != nil {
		t.Fatal("child worker connection")
	}
	ap, err := pgxpool.New(ctx, os.Getenv("INTEGRATION_APP_DATABASE_URL"))
	if err != nil {
		t.Fatal("child app connection")
	}
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	s, err := NewService(ctx, cfg, wp, log)
	if err != nil {
		t.Fatal("child service unavailable")
	}
	app, err := NewService(ctx, cfg, ap, log)
	if err != nil {
		t.Fatal("child app service unavailable")
	}
	u, err := db.New(wp).WorkerMediaUpload(ctx, db.WorkerMediaUploadParams{ID: id, Generation: 1})
	if err != nil {
		t.Fatal("child upload missing")
	}
	object := ObjectFor(u)
	if phase == "chunk" {
		payload, err := os.ReadFile("testdata/canvas-h264.mp4")
		if err != nil {
			t.Fatal("child fixture missing")
		}
		if err = app.Storage.WriteChunk(ctx, object, Chunk{Length: u.TotalBytes, SHA256: u.Sha256}, bytes.NewReader(payload), false); err != nil {
			t.Fatal("child chunk write")
		}
		os.Exit(73)
	}
	if err = app.Storage.Assemble(ctx, object, []Chunk{{Length: u.TotalBytes, SHA256: u.Sha256}}); err != nil {
		t.Fatal("child assembly")
	}
	if phase == "assembly" {
		os.Exit(73)
	}
	scoped := func() (pgx.Tx, *db.Queries) {
		tx, err := ap.Begin(ctx)
		if err != nil {
			t.Fatal("child app transaction")
		}
		hash, err := hex.DecodeString(os.Getenv("SCREEN_TRACK_CRASH_SESSION_HASH"))
		if err != nil || len(hash) != 32 {
			t.Fatal("child session fixture invalid")
		}
		if _, err = db.New(tx).BindSession(ctx, hash); err != nil {
			t.Fatal("child bound owner session")
		}
		if _, err = tx.Exec(ctx, "SELECT set_config('screen_track.workspace',$1,true)", u.WorkspaceID.String()); err != nil {
			t.Fatal("child local context")
		}
		if _, err = tx.Exec(ctx, "SELECT screen_track.lock_workspace($1)", u.WorkspaceID); err != nil {
			t.Fatal("child workspace lock")
		}
		return tx, db.New(tx)
	}
	if phase == "enqueue_rollback" || phase == "enqueue_commit" {
		tx, q := scoped()
		queued, err := q.QueueMediaUpload(ctx, u.ID)
		if err != nil {
			t.Fatal("child queue transition")
		}
		if err = app.Enqueue(ctx, tx, queued, "validate", time.Time{}); err != nil {
			t.Fatal("child job insertion")
		}
		if phase == "enqueue_commit" {
			if err = tx.Commit(ctx); err != nil {
				t.Fatal("child queue commit")
			}
		}
		os.Exit(73)
	}
	probe := Probe{Executable: cfg.FFprobe, Timeout: cfg.ProbeTimeout}
	if err = probe.Check(ctx, s.Storage, object, u.ContentType, Manifest{Width: u.ManifestWidth, Height: u.ManifestHeight, DurationMS: u.ManifestDurationMs}); err != nil {
		t.Fatal("child native validation")
	}
	if err = s.Storage.Seal(object); err != nil {
		t.Fatal("child seal")
	}
	tx, err := wp.Begin(ctx)
	if err != nil {
		t.Fatal("child publish transaction")
	}
	changed, err := db.New(tx).WorkerMediaAction(ctx, db.WorkerMediaActionParams{PID: u.ID, PGeneration: u.Generation, PAction: "publish"})
	if err != nil || !changed {
		t.Fatal("child publish transition")
	}
	ready, err := db.New(tx).WorkerMediaUpload(ctx, db.WorkerMediaUploadParams{ID: u.ID, Generation: 1})
	if err != nil {
		t.Fatal("child ready state")
	}
	if err = s.Enqueue(ctx, tx, ready, "cleanup", time.Time{}); err != nil {
		t.Fatal("child cleanup enqueue")
	}
	if phase == "publish_rollback" {
		os.Exit(73)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal("child publish commit")
	}
	if phase == "publish_commit" {
		os.Exit(73)
	}
	tx, q := scoped()
	changed, err = q.DeleteMedia(ctx, db.DeleteMediaParams{PID: u.ID, PGeneration: u.Generation})
	if err != nil || !changed {
		t.Fatal("child delete tombstone")
	}
	ready.State = "deleting"
	ready.Generation++
	if err = app.Enqueue(ctx, tx, ready, "cleanup", time.Time{}); err != nil {
		t.Fatal("child delete enqueue")
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal("child delete commit")
	}
	if phase == "delete_tombstone" {
		os.Exit(73)
	}
	if phase == "delete_unlink" {
		if err = s.Storage.Cleanup(ObjectFor(ready), false); err != nil {
			t.Fatal("child delete unlink")
		}
		os.Exit(73)
	}
	t.Fatal("unknown crash phase")
}

func TestLifecycleProcessCrashes(t *testing.T) {
	f := newLifecycleFixture(t)
	// This post-authorization crash fixture needs an actual fresh owner session.
	// HTTP/MFA denials are independently exercised by the company deletion tests.
	hash := sha256.Sum256([]byte(NewID().String()))
	if _, err := f.owner.Exec(t.Context(), "INSERT INTO screen_track.sessions(token_hash,account_id,expires_at,elevated_until,provider_client,provider_sid,provider_issued_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes',clock_timestamp()+interval '5 minutes','crash-test','isolated-crash-session',clock_timestamp())", hash[:], f.actor); err != nil {
		t.Fatal("create crash phase owner session")
	}
	for _, phase := range []string{"chunk", "assembly", "enqueue_rollback", "enqueue_commit", "publish_rollback", "publish_commit", "delete_tombstone", "delete_unlink"} {
		t.Run(phase, func(t *testing.T) {
			state := "uploading"
			committed := phase != "chunk"
			if phase == "publish_rollback" || phase == "publish_commit" || phase == "delete_tombstone" || phase == "delete_unlink" {
				state = "queued"
			}
			u, _ := f.upload(t, state, committed)
			if phase == "chunk" {
				if err := f.app.Storage.Cleanup(ObjectFor(u), false); err != nil {
					t.Fatal(err)
				}
			}
			cfg, err := json.Marshal(f.cfg)
			if err != nil {
				t.Fatal(err)
			}
			executable, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			child := exec.CommandContext(t.Context(), executable, "-test.run=^TestLifecycleCrashChild$", "-test.v")
			child.Env = append(os.Environ(), "SCREEN_TRACK_CRASH_PHASE="+phase, "SCREEN_TRACK_CRASH_CONFIG="+string(cfg), "SCREEN_TRACK_CRASH_ID="+u.ID.String(), "SCREEN_TRACK_CRASH_SESSION_HASH="+hex.EncodeToString(hash[:]))
			output, err := child.CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 73 {
				t.Fatalf("phase child did not reach hard exit: %v; %s", err, output)
			}
			restarted, err := NewService(t.Context(), f.cfg, f.worker.Pool, f.logger)
			if err != nil {
				t.Fatal(err)
			}
			defer restarted.Close()
			if err = restarted.Reconcile(t.Context()); err != nil {
				t.Fatal(err)
			}
			current, err := db.New(f.owner).MediaUploadByID(t.Context(), u.ID)
			if err != nil {
				t.Fatal(err)
			}
			switch phase {
			case "chunk", "assembly", "enqueue_rollback":
				if current.State != "uploading" || current.ReceivedBytes != u.TotalBytes {
					t.Fatal("restart invented completion or lost persisted progress")
				}
				var jobs int
				if err = f.owner.QueryRow(t.Context(), "SELECT count(*) FROM screen_track_jobs.river_job WHERE args->>'upload_id'=$1 AND args->>'operation'='validate'", u.ID.String()).Scan(&jobs); err != nil || jobs != 0 {
					t.Fatal("uncommitted enqueue survived", err)
				}
				if phase != "chunk" {
					if err = restarted.Storage.Verify(t.Context(), ObjectFor(current)); err != nil {
						t.Fatal("unaccepted assembly lost", err)
					}
				}
			default:
				runtime, err := StartWorker(t.Context(), f.cfg, f.worker.Pool, f.logger)
				if err != nil {
					t.Fatal(err)
				}
				want := "ready"
				if phase == "delete_tombstone" || phase == "delete_unlink" {
					want = "deleted"
				}
				waitMedia(t, func() bool {
					current, err = db.New(f.owner).MediaUploadByID(t.Context(), u.ID)
					return err == nil && current.State == want && current.StagingReservedBytes == 0
				})
				stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				err = runtime.Stop(stop)
				cancel()
				if err != nil {
					t.Fatal(err)
				}
				if want == "ready" {
					if err = restarted.Storage.Verify(t.Context(), ObjectFor(current)); err != nil {
						t.Fatal("recovered publication bytes", err)
					}
				} else {
					if current.Generation != 2 || current.StorageReservedBytes != 0 {
						t.Fatal("delete recovery lost tombstone or reservation release")
					}
					if _, err = restarted.Storage.Open(ObjectFor(current)); !errors.Is(err, os.ErrNotExist) {
						t.Fatal("deleted bytes resurrected", err)
					}
				}
			}
			var active int64
			if err = f.owner.QueryRow(t.Context(), "SELECT active_ms FROM screen_track.recordings WHERE id=$1", u.RecordingID).Scan(&active); err != nil || active != 2000 {
				t.Fatal("crash recovery changed recorded usage", err)
			}
		})
	}
}
