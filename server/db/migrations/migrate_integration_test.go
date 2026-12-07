package migrations

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// A rerun must preserve both application data and the original migration ledger.
func TestMigrationRerunPreservesDataAndHistory(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_OWNER_DATABASE_URL")
	if dsn == "" {
		t.Skip("set INTEGRATION_OWNER_DATABASE_URL to an isolated database ending in _test")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || !strings.HasSuffix(cfg.Database, "_test") || cfg.User != "screen_track_owner" {
		t.Fatal("migration regression requires the owner role and an isolated _test database")
	}
	conn, err := pgx.ConnectConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal("could not connect to the isolated migration database")
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	if err := Run(t.Context(), conn); err != nil {
		t.Fatal(err)
	}
	probe := fmt.Sprintf("screen_track.recovery_probe_%d", time.Now().UnixNano())
	if _, err := conn.Exec(t.Context(), "CREATE TABLE "+probe+" (value text NOT NULL)"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = conn.Exec(context.Background(), "DROP TABLE "+probe) })
	if _, err := conn.Exec(t.Context(), "INSERT INTO "+probe+" (value) VALUES ('retained')"); err != nil {
		t.Fatal(err)
	}
	ledger := func() string {
		t.Helper()
		var snapshot string
		if err := conn.QueryRow(t.Context(), `SELECT string_agg(
			version::text || ':' || checksum || ':' || applied_at::text, ',' ORDER BY version)
			FROM screen_track.schema_migrations`).Scan(&snapshot); err != nil {
			t.Fatal(err)
		}
		return snapshot
	}
	before := ledger()
	for range 2 {
		if err := Run(t.Context(), conn); err != nil {
			t.Fatal(err)
		}
	}
	if after := ledger(); after != before {
		t.Fatal("rerun changed migration versions, checksums or application timestamps")
	}
	var value string
	if err := conn.QueryRow(t.Context(), "SELECT value FROM "+probe).Scan(&value); err != nil || value != "retained" {
		t.Fatalf("rerun lost existing application data: value=%q, error=%v", value, err)
	}
}
