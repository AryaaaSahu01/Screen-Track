package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"net/http"
	"time"
)

func (s *Server) admitStopped(r *http.Request, q *db.Queries, a db.BindSessionRow, w db.GetWorkspaceRow) (response, error) {
	if err := isBusiness(w); err != nil {
		return response{}, err
	}
	id, err := parseID(r.PathValue("recording"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		Claim     encryptedmedia.StoppedClaim `json:"claim"`
		Signature string                      `json:"signature"`
	}](r)
	if err != nil {
		return response{}, err
	}
	c := body.Claim
	message, err := c.SigningBytes()
	if err != nil || c.AccountID != a.ID.String() || c.WorkspaceID != w.ID.String() || c.RecordingID != id.String() {
		return response{}, invalid("The stopped recording claim does not match this account and resource.")
	}
	request, err := parseID(c.RequestID)
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	now, err := captureClock(ctx, q, a.ID)
	if err != nil {
		return response{}, err
	}
	key, err := q.LockActiveSigningKey(ctx, c.SigningKeyID)
	if store.IsMissing(err) {
		return response{}, fail(403, "signing_key_inactive", "Enroll or authorize this device before requesting admission. The recording remains local.")
	}
	if err != nil {
		return response{}, err
	}
	if c.Verify(key.PublicKey, body.Signature) != nil {
		return response{}, invalid("The stopped recording signature is invalid.")
	}
	fingerprint := sha256.Sum256(message)
	fp := hex.EncodeToString(fingerprint[:])
	receipt, err := q.StoppedAdmission(ctx, request)
	status := 201
	if err == nil {
		if receipt.Fingerprint != fp || receipt.WorkspaceID != w.ID || receipt.RecordingID != id {
			return response{}, conflict("idempotency_conflict", "The saved admission request differs. Keep the original local recording.")
		}
		status = 200
	} else if !store.IsMissing(err) {
		return response{}, err
	}
	var row db.ScreenTrackRecording
	if status == 200 {
		row, err = q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: w.ID, ID: id})
	} else {
		if _, exists := q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: w.ID, ID: id}); exists == nil {
			return response{}, conflict("recording_exists", "This recording already has server history. It cannot be admitted again or rebound.")
		} else if !store.IsMissing(exists) {
			return response{}, exists
		}
		if c.ActiveMS > s.cfg.MaxSessionActiveMS {
			return response{}, conflict("session_limit", "The stopped recording exceeds the existing session limit.")
		}
		if err = s.requireRecordingBudget(ctx, q, w.ID, now, c.ActiveMS); err != nil {
			return response{}, err
		}
		row, err = q.StartStoppedRecording(ctx, db.StartStoppedRecordingParams{WorkspaceID: w.ID, ID: id, Mode: c.Mode, StartedAt: stamp(now), MaxActiveMs: c.ActiveMS, ClientStartedAt: stamp(time.UnixMilli(c.ClientStartedMS)), ClientStoppedAt: stamp(time.UnixMilli(c.ClientStoppedMS))})
		if err == nil {
			err = q.InsertStoppedAdmission(ctx, db.InsertStoppedAdmissionParams{RequestID: request, WorkspaceID: w.ID, RecordingID: id, Fingerprint: fp})
		}
		if err == nil {
			err = q.AppendReviewAuditEvent(ctx, db.AppendReviewAuditEventParams{WorkspaceID: w.ID, Action: "recording.stopped_admitted", TargetID: id, SubjectID: a.ID})
		}
	}
	if err != nil {
		return response{}, err
	}
	return jsonResponse(status, map[string]any{"recording": viewRecording(row), "request_id": c.RequestID, "admitted_at": row.StartedAt, "provenance": "client_reported"}), nil
}
