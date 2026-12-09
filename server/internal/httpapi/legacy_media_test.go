package httpapi

import (
	"github.com/jackc/pgx/v5"
	"strings"
	"testing"
)

// Test-only owner seeding labels the historical asset fixtures this suite was
// written for. Production cannot change a recording's protection policy.
func markLegacyRecording(t *testing.T, owner *pgx.Conn, recordingPath string) {
	t.Helper()
	id := recordingPath[strings.LastIndex(recordingPath, "/")+1:]
	result, err := owner.Exec(t.Context(), "UPDATE screen_track.recordings SET media_protection='legacy_plaintext' WHERE id=$1", id)
	if err != nil || result.RowsAffected() != 1 {
		t.Fatal("legacy recording fixture", err)
	}
}
