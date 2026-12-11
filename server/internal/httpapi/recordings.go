package httpapi

import (
	"context"
	"encoding/base64"
	"net/http"
	"strings"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5/pgtype"
)

type recordingView struct {
	ID              pgtype.UUID        `json:"id"`
	WorkspaceID     pgtype.UUID        `json:"workspace_id"`
	AccountID       pgtype.UUID        `json:"account_id"`
	Mode            string             `json:"mode"`
	Status          string             `json:"status"`
	StartedAt       pgtype.Timestamptz `json:"started_at"`
	ActiveMS        pgtype.Int8        `json:"active_ms"`
	ClosedAt        pgtype.Timestamptz `json:"closed_at"`
	CloudPlayable   bool               `json:"cloud_playable"`
	CloudAvailable  bool               `json:"cloud_available"`
	MediaProtection string             `json:"media_protection"`
	AdmissionKind   string             `json:"admission_kind"`
	ClientStartedAt pgtype.Timestamptz `json:"client_started_at"`
	ClientStoppedAt pgtype.Timestamptz `json:"client_stopped_at"`
	CapturedAt      pgtype.Timestamptz `json:"captured_at"`
}

func viewRecording(row db.ScreenTrackRecording) recordingView {
	captured := row.StartedAt
	if row.ClientStartedAt.Valid {
		captured = row.ClientStartedAt
	}
	return recordingView{
		ID: row.ID, WorkspaceID: row.WorkspaceID, AccountID: row.AccountID, Mode: row.Mode,
		AdmissionKind: row.AdmissionKind, ClientStartedAt: row.ClientStartedAt, ClientStoppedAt: row.ClientStoppedAt, CapturedAt: captured,
		Status: row.Status, StartedAt: row.StartedAt, ActiveMS: row.ActiveMs, ClosedAt: row.ClosedAt, CloudPlayable: row.CloudPlayable, CloudAvailable: row.CloudAvailable, MediaProtection: row.MediaProtection,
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
		ReservedUntil: row.ReservedUntil.Time.UTC(), MaxActiveMS: row.MaxActiveMs,
	}
}

type captureInput struct {
	CaptureID       string `json:"capture_id"`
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
			return response{}, invalid("Choose a new capture ID when resuming.")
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
	row, err := q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: w.ID, ID: id})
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
		if row.Status != "open" || row.Mode != body.Mode || row.MaxActiveMs != body.MaxActiveMS {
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
			return response{}, staleCapture()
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
			ReservedUntil: stamp(now.Add(s.cfg.ReservationTTL)), MaxActiveMs: body.MaxActiveMS,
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

func (s *Server) putCaptureLease(ctx context.Context, q *db.Queries, row db.ScreenTrackRecording, now time.Time, status int) (response, error) {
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

func (s *Server) renewCapture(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("recording"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		CaptureID string `json:"capture_id"`
	}](r)
	if err != nil {
		return response{}, err
	}
	capture, err := parseID(body.CaptureID)
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	now, err := captureClock(ctx, q, a.ID)
	if err != nil {
		return response{}, err
	}
	row, err := q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: w.ID, ID: id})
	if err != nil {
		return response{}, err
	}
	if row.AccountID != a.ID {
		return response{}, notFound()
	}
	if row.Status != "open" || row.CaptureID != capture {
		return response{}, staleCapture()
	}
	if !row.ReservedUntil.Time.After(now) {
		return response{}, reservationExpired()
	}
	lease, err := q.GetLease(ctx)
	if err != nil && !store.IsMissing(err) {
		return response{}, err
	}
	if !sameLiveLease(lease, w.ID, id, capture, now) {
		return response{}, staleCapture()
	}
	return s.putCaptureLease(ctx, q, row, now, http.StatusOK)
}

func finishRecording(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("recording"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		CaptureID string `json:"capture_id"`
		Status    string `json:"status"`
		ActiveMS  *int64 `json:"active_ms"`
	}](r)
	if err != nil {
		return response{}, err
	}
	capture, err := parseID(body.CaptureID)
	if err != nil {
		return response{}, err
	}
	var active pgtype.Int8
	switch body.Status {
	case "local_finalized":
		if body.ActiveMS == nil || *body.ActiveMS <= 0 {
			return response{}, invalid("Provide a positive active_ms after finalizing a capture locally.")
		}
		active = pgtype.Int8{Int64: *body.ActiveMS, Valid: true}
	case "abandoned":
		if body.ActiveMS != nil {
			return response{}, invalid("Omit active_ms for an abandoned recording.")
		}
	default:
		return response{}, invalid("Use local_finalized or abandoned for status")
	}
	ctx := r.Context()
	now, err := captureClock(ctx, q, a.ID)
	if err != nil {
		return response{}, err
	}
	row, err := q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: w.ID, ID: id})
	if err != nil {
		return response{}, err
	}
	if row.AccountID != a.ID {
		return response{}, notFound()
	}
	if capture != row.CaptureID {
		return response{}, staleCapture()
	}
	if row.Status != "open" {
		if row.Status == body.Status && row.ActiveMs == active {
			return jsonResponse(http.StatusOK, viewRecording(row)), nil
		}
		return response{}, conflict("recording_closed", "This recording was already close with a different outcome.")
	}
	if active.Valid && !row.ReservedUntil.Time.After(now) {
		return response{}, reservationExpired()
	}
	if active.Valid && active.Int64 > row.MaxActiveMs {
		return response{}, conflict("duration_limit", "Reported active time exceeds the original reservation.")
	}
	row, err = q.CloseRecording(ctx, db.CloseRecordingParams{
		WorkspaceID: w.ID, ID: id, Status: body.Status, ClosedAt: stamp(now), ActiveMs: active,
	})
	if err != nil {
		return response{}, err
	}
	if err = q.RemoveMatchingLease(ctx, db.RemoveMatchingLeaseParams{
		WorkspaceID: w.ID, RecordingID: id, CaptureID: capture,
	}); err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, viewRecording(row)), nil
}

func staleCapture() error {
	return conflict("capture_stale", "This capture ID no longer holds an active lease for the recording.")
}

func reservationExpired() error {
	return conflict("reservation_expired", "The server reservation expired. Keep any saved file available on its device.")
}

func getRecording(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("recording"))
	if err != nil {
		return response{}, err
	}
	row, err := q.GetRecording(r.Context(), db.GetRecordingParams{WorkspaceID: w.ID, ID: id})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, viewRecording(row)), nil
}

func listRecordings(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	size, err := pageSize(r)
	if err != nil {
		return response{}, err
	}
	params := db.ListRecordingsParams{WorkspaceID: w.ID, TimeZone: w.TimeZone, PageSize: size + 1}
	month, day := r.URL.Query().Get("month"), r.URL.Query().Get("date")
	if month != "" && day != "" {
		return response{}, invalid("Use eithe month or date for the recording list.")
	}
	if month != "" || day != "" {
		loc, err := location(w.TimeZone)
		if err != nil {
			return response{}, err
		}
		input, layout := month, "2006-01"
		if day != "" {
			input, layout = day, "2006-01-02"
		}
		from, to, err := window(input, layout, loc, time.Now())
		if err != nil {
			return response{}, err
		}
		params.FromTime, params.ToTime = stamp(from), stamp(to)
	}
	if encoded := r.URL.Query().Get("cursor"); encoded != "" {
		at, id, err := readRecordingCursor(encoded)
		if err != nil {
			return response{}, err
		}
		params.BeforeTime, params.BeforeID = stamp(at), id
	}
	rows, err := q.ListRecordings(r.Context(), params)
	if err != nil {
		return response{}, err
	}
	items := make([]recordingView, 0, len(rows))
	for _, row := range rows {
		captured := row.CapturedAt
		items = append(items, recordingView{
			ID: row.ID, WorkspaceID: row.WorkspaceID, AccountID: row.AccountID, Mode: row.Mode,
			AdmissionKind: row.AdmissionKind, ClientStartedAt: row.ClientStartedAt, ClientStoppedAt: row.ClientStoppedAt, CapturedAt: captured,
			Status: row.Status, StartedAt: row.StartedAt, ActiveMS: row.ActiveMs, ClosedAt: row.ClosedAt, CloudPlayable: row.CloudPlayable, CloudAvailable: row.CloudAvailable, MediaProtection: row.MediaProtection,
		})
	}
	return jsonResponse(http.StatusOK, makePage(items, size, recordingCursor)), nil
}

func recordingCursor(row recordingView) string {
	captured := row.CapturedAt
	if !captured.Valid {
		captured = row.StartedAt
	}
	return base64.RawURLEncoding.EncodeToString([]byte(captured.Time.UTC().Format(time.RFC3339Nano) + "/" + row.ID.String()))
}

func readRecordingCursor(cursor string) (time.Time, pgtype.UUID, error) {
	problem := invalid("Use a cursor from the preceding page.")
	if len(cursor) > 128 {
		return time.Time{}, pgtype.UUID{}, problem
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
	if err != nil {
		return time.Time{}, pgtype.UUID{}, problem
	}
	left, right, ok := strings.Cut(string(raw), "/")
	if !ok {
		return time.Time{}, pgtype.UUID{}, problem
	}
	at, err := time.Parse(time.RFC3339Nano, left)
	if err != nil || at.Year() < 2000 || at.Year() > 9999 {
		return time.Time{}, pgtype.UUID{}, problem
	}
	id, err := parseID(right)
	return at, id, err
}

func recordingCalendar(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	loc, err := location(w.TimeZone)
	if err != nil {
		return response{}, err
	}
	from, to, err := window(r.URL.Query().Get("month"), "2006-01", loc, time.Now())
	if err != nil {
		return response{}, err
	}
	items, err := q.RecordingCalendar(r.Context(), db.RecordingCalendarParams{
		WorkspaceID: w.ID, TimeZone: w.TimeZone, FromTime: stamp(from), ToTime: stamp(to),
	})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, struct {
		Month    string                    `json:"month"`
		TimeZone string                    `json:"time_zone"`
		Days     []db.RecordingCalendarRow `json:"days"`
	}{from.Format("2006-01"), w.TimeZone, items}), nil
}

func (s *Server) workspaceUsage(r *http.Request, q *db.Queries, _ db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isAdmin(w); err != nil {
		return response{}, err
	}
	from, to, err := window(r.URL.Query().Get("month"), "2006-01", time.UTC, time.Now())
	if err != nil {
		return response{}, err
	}
	usage, err := q.WorkspaceUsage(r.Context(), db.WorkspaceUsageParams{
		WorkspaceID: w.ID, FromTime: stamp(from), ToTime: stamp(to),
	})
	if err != nil {
		return response{}, err
	}
	return jsonResponse(http.StatusOK, struct {
		db.WorkspaceUsageRow
		Month        string `json:"month"`
		LimitMS      int64  `json:"monthly_limit_ms"`
		SessionMaxMs int64  `json:"session_limit_ms"`
	}{usage, from.Format("2006-01"), s.cfg.MonthlyActiveLimitMS, s.cfg.MaxSessionActiveMS}), nil
}

func window(input, layout string, zone *time.Location, now time.Time) (time.Time, time.Time, error) {
	if input == "" {
		input = now.In(zone).Format(layout)
	}
	//The wall clock label uses UTC for time. Sql compares local clock labels
	//precisely and uses the surrounding utc range for index lookup.
	from, err := time.Parse(layout, input)
	if err != nil || from.Format(layout) != input || from.Year() < 2000 || from.Year() > 9998 {
		return time.Time{}, time.Time{}, invalid("Use YYYY-MM for a month or YYYY-MM-DD for a date.")
	}
	var to time.Time
	if layout == "2006-01" {
		to = from.AddDate(0, 1, 0)
	} else {
		to = from.AddDate(0, 0, 1)
	}
	return from, to, nil
}
