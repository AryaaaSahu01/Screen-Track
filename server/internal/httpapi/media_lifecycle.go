package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
)

// Deletion concerns the server artifact only. Receipt, tombstone, audit and job
// share one transaction; no filesystem operation is performed in this request.
func (s *Server) deleteMedia(_ http.ResponseWriter, r *http.Request) (response, error) {
	kind := r.PathValue("artifact")
	if kind != "fast" && kind != "screenshots" {
		return response{}, notFound()
	}
	body, err := readJSON[mediaAction](r)
	if err != nil {
		return response{}, err
	}
	request, err := mediaID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	err = s.mediaAuth(r, true, false, func(ctx context.Context, tx pgx.Tx, q *db.Queries, scope mediaScope) error {
		if scope.workspace.Role != "owner" {
			return forbidden()
		}
		if err := needElevation(scope.actor); err != nil {
			return err
		}
		fp := mediaFingerprint([]any{"delete", scope.workspace.ID, scope.recording.ID, kind})
		prior, err := q.GetMediaRequest(ctx, request)
		if err == nil {
			if prior.Operation != "delete" || prior.Fingerprint != fp {
				return conflict("idempotency_conflict", "Request ID belongs to another operation.")
			}
			return nil
		}
		if !store.IsMissing(err) {
			return err
		}
		u, err := q.LatestMediaArtifact(ctx, db.LatestMediaArtifactParams{WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, Artifact: kind})
		if err != nil {
			return err
		}
		if u.State == "deleting" || u.State == "deleted" {
			return conflict("media_deleted", "The server artifact was already deleted; retry its original request ID.")
		}
		changed, err := q.DeleteMedia(ctx, db.DeleteMediaParams{PID: u.ID, PGeneration: u.Generation})
		if err != nil {
			return err
		}
		if !changed {
			return forbidden()
		}
		u.Generation++
		u.State = "deleting"
		if _, err = mediaClaim(ctx, q, request, u, "delete", 0, fp); err != nil {
			return err
		}
		if err = q.AppendReviewAuditEvent(ctx, db.AppendReviewAuditEventParams{WorkspaceID: scope.workspace.ID, Action: "media.deleted", TargetID: u.ID, SubjectID: u.AccountID}); err != nil {
			return err
		}
		return s.media.Enqueue(ctx, tx, u, "cleanup", time.Time{})
	})
	return noContent(), err
}
