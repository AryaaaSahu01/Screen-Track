package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

const closeRecording = `-- name: CloseRecording :one 
UPDATE screen_track.recordings SET status = $3, active_ms = $5, closed_at = $4
WHERE workspace_id = $1 AND id = $2 AND status = 'open'
RETURNING workspace_id, id, account_id, capture_id, mode, status, started_at, reserved_until, max_active_ms, active_ms, closed_at
`

type CloseRecordingParams struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	ID          pgtype.UUID        `json:"id"`
	Status      string             `json:"status"`
	ClosedAt    pgtype.Timestamptz `json:"closed_at"`
	ActiveMs    pgtype.Int8        `json:"active_ms"`
}

func (q *Queries) CloseRecording(ctx context.Context, arg CloseRecordingParams) (ScreenTrackRecording, error) {
	row := q.db.QueryRow(ctx, closeRecording,
		arg.WorkspaceID,
		arg.ID,
		arg.Status,
		arg.ClosedAt,
		arg.ActiveMs,
	)
	var i ScreenTrackRecording
	err := row.Scan(
		&i.WorkspaceID,
		&i.ID,
		&i.AccountID,
		&i.CaptureID,
		&i.Mode,
		&i.Status,
		&i.StartedAt,
		&i.ReservedUntil,
		&i.MaxActiveMs,
		&i.ActiveMs,
		&i.ClosedAt,
	)
	return i, err
}

const databaseTime = `-- name: DatabaseTime :one
SELECT clock_timestamp()::timestamptz AS now
`

func (q *Queries) DatabaseTime(ctx context.Context) (pgtype.Timestamptz, error) {
	row := q.db.QueryRow(ctx, databaseTime)
	var now pgtype.Timestamptz
	err := row.Scan(&now)
	return now, err
}

const getLease = `-- name: GetLease :one
SELECT workspace_id, account_id, recording_id, capture_id, expires_at
FROM screen_track.recording_leases WHERE account_id = screen_track.actor_id()
`

type GetLeaseRow struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	AccountID   pgtype.UUID        `json:"account_id"`
	RecordingID pgtype.UUID        `json:"recording_id"`
	CaptureID   pgtype.UUID        `json:"capture_id"`
	ExpiresAt   pgtype.Timestamptz `json:"expires_at"`
}

func (q *Queries) GetLease(ctx context.Context) (GetLeaseRow, error) {
	row := q.db.QueryRow(ctx, getLease)
	var i GetLeaseRow
	err := row.Scan(
		&i.WorkspaceID,
		&i.AccountID,
		&i.RecordingID,
		&i.CaptureID,
		&i.ExpiresAt,
	)
	return i, err
}

const getRecording = `-- name: GetRecording :one
SELECT workspace_id, id, account_id, capture_id, mode, status, started_at, reserved_until, max_active_ms, active_ms, closed_at
FROM screen_track.recordings WHERE workspace_id = $1 AND id = $2
`

type GetRecordingParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ID          pgtype.UUID `json:"id"`
}

func (q *Queries) GetRecording(ctx context.Context, arg GetRecordingParams) (ScreenTrackRecording, error) {
	row := q.db.QueryRow(ctx, getRecording, arg.WorkspaceID, arg.ID)
	var i ScreenTrackRecording
	err := row.Scan(
		&i.WorkspaceID,
		&i.ID,
		&i.AccountID,
		&i.CaptureID,
		&i.Mode,
		&i.Status,
		&i.StartedAt,
		&i.ReservedUntil,
		&i.MaxActiveMs,
		&i.ActiveMs,
		&i.ClosedAt,
	)
	return i, err
}

const listRecordings = `-- name: ListRecordings :many
SELECT workspace_id, id, account_id, mode, status, started_at, active_ms, closed_at
FROM screen_track.recordings WHERE workspace_id = $1 AND status <> 'abandoned'
    AND ($2::timestamptz IS NULL OR
        (started_at >= $2::timestamptz - interval '26 hours'
         AND started_at AT TIME ZONE $3::text >= $2::timestamptz AT TIME ZONE 'UTC'))
    AND ($4::timestamptz IS NULL OR
        (started_at < $4::timestamptz + interval '26 hours'
         AND started_at AT TIME ZONE $3::text < $4::timestamptz AT TIME ZONE 'UTC'))
    AND ($5::timestamptz IS NULL OR
        (started_at, id) < ($5::timestamptz, $6::uuid))
ORDER BY started_at DESC, id DESC LIMIT $7::integer
`

type ListRecordingsParams struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	FromTime    pgtype.Timestamptz `json:"from_time"`
	TimeZone    string             `json:"time_zone"`
	ToTime      pgtype.Timestamptz `json:"to_time"`
	BeforeTime  pgtype.Timestamptz `json:"before_time"`
	BeforeID    pgtype.UUID        `json:"before_id"`
	PageSize    int32              `json:"page_size"`
}
