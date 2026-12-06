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

type ListRecordingsRow struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	ID          pgtype.UUID        `json:"id"`
	AccountID   pgtype.UUID        `json:"account_id"`
	Mode        string             `json:"mode"`
	Status      string             `json:"status"`
	StartedAt   pgtype.Timestamptz `json:"started_at"`
	ActiveMs    pgtype.Int8        `json:"active_ms"`
	ClosedAt    pgtype.Timestamptz `json:"closed_at"`
}

func (q *Queries) ListRecordings(ctx context.Context, arg ListRecordingsParams) ([]ListRecordingsRow, error) {
	rows, err := q.db.Query(ctx, listRecordings,
		arg.WorkspaceID,
		arg.FromTime,
		arg.TimeZone,
		arg.ToTime,
		arg.BeforeTime,
		arg.BeforeID,
		arg.PageSize,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ListRecordingsRow{}
	for rows.Next() {
		var i ListRecordingsRow
		if err := rows.Scan(
			&i.WorkspaceID,
			&i.ID,
			&i.AccountID,
			&i.Mode,
			&i.Status,
			&i.StartedAt,
			&i.ActiveMs,
			&i.ClosedAt,
		); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const putLease = `-- name: PutLease :one
INSERT INTO screen_track.recording_leases (account_id, workspace_id, recording_id, capture_id, expires_at)
VALUES (screen_track.actor_id(), $1, $2, $3, $4)
ON CONFLICT (account_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, recording_id = EXCLUDED.recording_id,
    capture_id = EXCLUDED.capture_id, expires_at = EXCLUDED.expires_at
RETURNING account_id, workspace_id, recording_id, capture_id, expires_at
`

type PutLeaseParams struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	RecordingID pgtype.UUID        `json:"recording_id"`
	CaptureID   pgtype.UUID        `json:"capture_id"`
	ExpiresAt   pgtype.Timestamptz `json:"expires_at"`
}

func (q *Queries) PutLease(ctx context.Context, arg PutLeaseParams) (ScreenTrackRecordingLease, error) {
	row := q.db.QueryRow(ctx, putLease,
		arg.WorkspaceID,
		arg.RecordingID,
		arg.CaptureID,
		arg.ExpiresAt,
	)
	var i ScreenTrackRecordingLease
	err := row.Scan(
		&i.AccountID,
		&i.WorkspaceID,
		&i.RecordingID,
		&i.CaptureID,
		&i.ExpiresAt,
	)
	return i, err
}

const recordingBudget = `-- name: RecordingBudget :one
SELECT screen_track.recording_budget($1::uuid, $2::timestamptz,
    $3::timestamptz, $4::bigint, $5::bigint,
    $6::bigint)::text AS budget
`

type RecordingBudgetParams struct {
	WorkspaceID       pgtype.UUID        `json:"workspace_id"`
	FromTime          pgtype.Timestamptz `json:"from_time"`
	ToTime            pgtype.Timestamptz `json:"to_time"`
	IncomingMs        int64              `json:"incoming_ms"`
	LimitMs           int64              `json:"limit_ms"`
	LimitReservations int64              `json:"limit_reservations"`
}

func (q *Queries) RecordingBudget(ctx context.Context, arg RecordingBudgetParams) (string, error) {
	row := q.db.QueryRow(ctx, recordingBudget,
		arg.WorkspaceID,
		arg.FromTime,
		arg.ToTime,
		arg.IncomingMs,
		arg.LimitMs,
		arg.LimitReservations,
	)
	var budget string
	err := row.Scan(&budget)
	return budget, err
}

const recordingCalendar = `-- name: RecordingCalendar :many
SELECT to_char(started_at AT TIME ZONE $2::text, 'YYYY-MM-DD')::text AS day, count(*)::bigint AS sessions
FROM screen_track.recordings
WHERE workspace_id = $1 AND status = 'local_finalized'
AND started_at >= $3::timestamptz - interval '26 hours'
AND started_at < $4::timestamptz + interval '26 hours'
AND started_at AT TIME ZONE $2::text >= $3::timestamptz AT TIME ZONE 'UTC'
AND started_at AT TIME ZONE $2::text < $4::timestamptz AT TIME ZONE 'UTC'
GROUP BY 1 ORDER BY 1
`

type RecordingCalendarParams struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	TimeZone    string             `json:"time_zone"`
	FromTime    pgtype.Timestamptz `json:"from_time"`
	ToTime      pgtype.Timestamptz `json:"to_time"`
}
type RecordingCalendarRow struct {
	Day      string `json:"day"`
	Sessions int64  `json:"sessions"`
}

func (q *Queries) RecordingCalendar(ctx context.Context, arg RecordingCalendarParams) ([]RecordingCalendarRow, error) {
	rows, err := q.db.Query(ctx, recordingCalendar,
		arg.WorkspaceID,
		arg.TimeZone,
		arg.FromTime,
		arg.ToTime,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []RecordingCalendarRow{}
	for rows.Next() {
		var i RecordingCalendarRow
		if err := rows.Scan(&i.Day, &i.Sessions); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

const removeMatchingLease = `-- name: RemoveMatchingLease :exec
DELETE FROM screen_track.recording_leases WHERE account_id = screen_track.actor_id()
AND workspace_id = $1 AND recording_id = $2 AND capture_id = $3
`

type RemoveMatchingLeaseParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	RecordingID pgtype.UUID `json:"recording_id"`
	CaptureID   pgtype.UUID `json:"capture_id"`
}

func (q *Queries) RemoveMatchingLease(ctx context.Context, arg RemoveMatchingLeaseParams) error {
	_, err := q.db.Exec(ctx, removeMatchingLease, arg.WorkspaceID, arg.RecordingID, arg.CaptureID)
	return err
}

const resumeRecording = `-- name: ResumeRecording :one
UPDATE screen_track.recordings SET capture_id = $3
WHERE workspace_id = $1 AND id = $2 AND status = 'open'
RETURNING workspace_id, id, account_id, capture_id, mode, status, started_at, reserved_until, max_active_ms, active_ms, closed_at
`

type ResumeRecordingParams struct {
	WorkspaceID pgtype.UUID `json:"workspace_id"`
	ID          pgtype.UUID `json:"id"`
	CaptureID   pgtype.UUID `json:"capture_id"`
}

func (q *Queries) ResumeRecording(ctx context.Context, arg ResumeRecordingParams) (ScreenTrackRecording, error) {
	row := q.db.QueryRow(ctx, resumeRecording, arg.WorkspaceID, arg.ID, arg.CaptureID)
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

const startRecording = `-- name: StartRecording :one
INSERT INTO screen_track.recordings (workspace_id, id, account_id, capture_id, mode, started_at, reserved_until, max_active_ms)
VALUES ($1, $2, screen_track.actor_id(), $3, $4, $5, $6, $7)
RETURNING workspace_id, id, account_id, capture_id, mode, status, started_at, reserved_until, max_active_ms, active_ms, closed_at
`

type StartRecordingParams struct {
	WorkspaceID   pgtype.UUID        `json:"workspace_id"`
	ID            pgtype.UUID        `json:"id"`
	CaptureID     pgtype.UUID        `json:"capture_id"`
	Mode          string             `json:"mode"`
	StartedAt     pgtype.Timestamptz `json:"started_at"`
	ReservedUntil pgtype.Timestamptz `json:"reserved_until"`
	MaxActiveMs   int64              `json:"max_active_ms"`
}

func (q *Queries) StartRecording(ctx context.Context, arg StartRecordingParams) (ScreenTrackRecording, error) {
	row := q.db.QueryRow(ctx, startRecording,
		arg.WorkspaceID,
		arg.ID,
		arg.CaptureID,
		arg.Mode,
		arg.StartedAt,
		arg.ReservedUntil,
		arg.MaxActiveMs,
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

const workspaceUsage = `-- name: WorkspaceUsage :one
SELECT used_ms::bigint, reserved_ms::bigint, open_reservations::bigint
FROM screen_track.admin_workspace_usage($1::uuid, $2::timestamptz, $3::timestamptz)
`

type WorkspaceUsageParams struct {
	WorkspaceID pgtype.UUID        `json:"workspace_id"`
	FromTime    pgtype.Timestamptz `json:"from_time"`
	ToTime      pgtype.Timestamptz `json:"to_time"`
}
type WorkspaceUsageRow struct {
	UsedMs           int64 `json:"used_ms"`
	ReservedMs       int64 `json:"reserved_ms"`
	OpenReservations int64 `json:"open_reservations"`
}

func (q *Queries) WorkspaceUsage(ctx context.Context, arg WorkspaceUsageParams) (WorkspaceUsageRow, error) {
	row := q.db.QueryRow(ctx, workspaceUsage, arg.WorkspaceID, arg.FromTime, arg.ToTime)
	var i WorkspaceUsageRow
	err := row.Scan(&i.UsedMs, &i.ReservedMs, &i.OpenReservations)
	return i, err
}
