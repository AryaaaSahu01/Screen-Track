package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5/pgtype"
)

type recordingView struct {
	ID            pgtype.UUID        `json:"id"`
	WorkspaceID   pgtype.UUID        `json:"workspace_id"`
	AccountID     pgtype.UUID        `json:"account_id"`
	Mode          string             `json:"mode"`
	Status        string             `json:"status"`
	StartedAt     pgtype.Timestamptz `json:"started_at"`
	ActiveMS      pgtype.Int8        `json:"active_ms"`
	ClosedAt      pgtype.Timestamptz `json:"closed_at"`
	CloudPlayable bool               `json:"cloud_playable"`
}

func viewRecording(row db.ScreenTrackRecording) recordingView {
	return recordingView{
		ID: row.ID, WorkspaceID: row.WorkspaceID, AccountID: row.AccountID, Mode: row.Mode,
		Status: row.Status, StartedAt: row.StartedAt, ActiveMS: row.ActiveMS, ClosedAt: row.ClosedAt,
	}
}

type captureView struct {
	Recording     recordingView `json:"recording"`
	CaptureID     string        `json:"capture_id"`
	LeaseUntil    time.Time     `json:"lease_until"`
	ReservedUntil time.Time     `json:"reserved_until"`
	MaxActiveMS   int64         `json:"max_active_ms"`
}

func viewCapture(row db.ScreenTrackRecording, expires time.Time) captureView {
	return captureView{
		Recording: viewRecording(row), CaptureID: row.CaptureID.String(), LeaseUntil: expires.UTC(),
		ReservedUntil: row.ReservedUntil.Time.UTC(), MaxActiveMS: row.MaxActiveMS,
	}
}

type captureInput struct {
	CaptureID       string `json"capture_id"`
	PreviousCapture string `json:"previous_capture_id"`
	Mode            string `json:"mode"`
	MaxActiveMS     int64  `json:"max_active_ms"`
}

func (s *Server) acquireCapture(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("recording"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[captureInput](r)
	if err != nil {
		return response{}, err
	}
	capture, err := parseID(body.CaptureID)
	if err != nil {
		return response{}, err
	}
	var previous pgtype.UUID
	if body.PreviousCapture != "" {
		previous, err = parseID(body.PreviousCapture)
		if err != nil {
			return response{}, err
		}
		if capture == previous {
			return response{}, err
		}
	}
	if (body.Mode != "fast" && body.Mode != "screenshots" && body.Mode != "both") || body.MaxActiveMS <= 0 {
		return response{}, invalid("Use fast, screenshots or both with a positive max_active_ms.")
	}
	ctx := r.Context()
	now, err := captureClock(ctx, q, a.ID)
	if err != nil {
		return response{}, err
	}
	row, err := q.GetRecordings(ctx, db.GetRecordingsParams{WorkspaceID: w.ID, ID: id})
	exists := err == nil
	if err != nil && !store.IsMissing(err) {
		return response{}, err
	}
	lease, err := q.GetLease(ctx)
	if err != nil && !store.IsMissing(err) {
		return response{}, err
	}
	if exists {
		if row.AccountID != a.ID {
			return response{}, notFound()
		}
		if row.Status != "open" || row.Mode != body.Mode || row.MaxActiveMS != body.MaxActiveMS {
			return response{}, conflict("recording_conflict", "The recording is closedor its original settings differ.")
		}
		if !row.ReservedUntil.Time.After(now) {
			return response{}, reservationExpired()
		}
		if row.CaptureID == capture {
			if sameLiveLease(lease, w.ID, id, capture, now) {
				return jsonResponse(http.StatusOK, viewCapture(row, lease.ExpiresAt.Time)), nil
			}
			return response{}, staleCapture()
		}
		if previous != row.CaptureID {
			return response{}, staleCatpure()
		}
	} else {
		if previous.Valid {
			return response{}, notFound()
		}
		if body.MaxActiveMS > s.cfg.MaxSessionActiveMS {
			return response{}, conflict("session_limit", "The requested active duration exceeds the session limit.")
		}
	}
	if lease.ExpiresAt.Valid && lease.ExpiresAt.Time.After(now) {
		role, err := q.AccountWorkspaceRole(ctx, lease.WorkspaceID)
		if err != nil {
			return response{}, err
		}
		if role != "" {
			return response{}, conflict("capture_in_progress", "An active business capture already holds this account's lease.")
		}
	}
	status := http.StatusOK
	if exists {
		row, err = q.ResumeRecording(ctx, db.ResumeRecordingParams{WorkspaceID: w.ID, ID: id, CaptureID: capture})
	} else {
		if err := s.requireRecordingBudget(ctx, q, w.ID, now, body.MaxActiveMS); err != nil {
			return response{}, err
		}
		status = http.StatusCreated
		row, err = q.StartRecording(ctx, db.StartRecordingParams{
			WorkspaceID: w.ID, ID: id, CaptureID: capture, Mode: body.Mode, StartedAt: stamp(now),
			ReservedUntil: stamp(now.Add(s.cfg.ReservationTTL)), MaxActiveMS: body.MaxActiveMS,
		})
	}
	if err != nil {
		return response{}, err
	}
	return s.putCaptureLease(ctx, q, row, now, status)
}

func captureClock(ctx context.Context, q *db.Queries, account pgtype.UUID) (time.Time, error) {

	if err := q.LockAccount(ctx, account); err != nil {
		return time.Time{}, err
	}
	now, err := q.DatabaseTime(ctx)
	return now.Time.UTC(), err
}
func sameLiveLease(lease db.GetLeaseRow, workspace, recording, capture pgtype.UUID, now time.Time) bool {
	return lease.WorkspaceID == workspace && lease.RecordingID == recording && lease.CaptureID == capture &&
		lease.ExpiresAt.Valid && lease.ExpiresAt.Time.After(now)
}
func (s *Server) requireRecordingBudget(ctx context.Context, q *db.Queries, workspace pgtype.UUID, now time.Time, incoming int64) error {
	from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	budget, err := q.RecordingBudget(ctx, db.RecordingBudgetParams{
		WorkspaceID: workspace, FromTime: stamp(from), ToTime: stamp(from.AddDate(0, 1, 0)),
		IncomingMs: incoming, LimitMs: s.cfg.MonthlyActiveLimitMS, LimitReservations: s.cfg.MaxOpenReservations,
	})
	if err != nil {
		return err
	}
	switch budget {
	case "monthly":
		return conflict("monthly_limit", "The workspace's monthly active-time budget is exhausted.")
	case "reservations":
		return conflict("reservation_limit", "The workspace has reached its open recording limit.")
	case "available":
		return nil
	default:
		return forbidden()
	}
}

func (s *Server) putCaputreLease(ctx context.Context, q *db.Queries, row db.ScreenTrackRecording, now time.Time, status int) (response, error) {
	expires := now.Add(s.cfg.CaptureLeaseTTL)
	if expires.After(row.ReservedUntil.Time) {
		expires = row.ReservedUntil.Time
	}
	lease, err := q.PutLease(ctx, db.PutLeaseParams{
		WorkspaceID: row.WorkspaceID, RecordingID: row.ID, CaptureID: row.CaptureID, ExpiresAt: stamp(expires),
	})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(status, viewCapture(row, lease.ExpiresAt.Time)), nil
}
