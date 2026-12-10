package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
)

func (s *Server) createEncryptedMediaUpload(_ http.ResponseWriter, r *http.Request) (response, error) {
	body, err := readJSON[struct {
		RequestID  string                    `json:"request_id"`
		Encryption encryptedmedia.Descriptor `json:"encryption"`
	}](r)
	if err != nil {
		return response{}, err
	}
	d := body.Encryption
	if d.CiphertextBytes > s.media.Config.MaxFileBytes || d.CiphertextBytes > s.media.Config.ChunkBytes*4096 {
		return response{}, fail(413, "media_too_large", "Ciphertext exceeds the configured file limit. Keep your local file.")
	}
	if _, err = d.SigningBytes(); err != nil {
		return response{}, invalid("Use the supported bounded encrypted artifact contract.")
	}
	if _, err = encryptedmedia.Decode(d.Signature, 64, 64); err != nil {
		return response{}, invalid("Use an Ed25519 artifact signature.")
	}
	if body.RequestID != d.ArtifactID {
		return response{}, invalid("The logical artifact ID must equal request_id.")
	}
	return s.createMediaIntent(r, mediaIntent{RequestID: body.RequestID, Artifact: d.Artifact, ContentType: encryptedmedia.ContentType, TotalBytes: d.CiphertextBytes, SHA256: d.CiphertextSHA256, encrypted: &d})
}
func ensureEncryptedWritable(ctx context.Context, q *db.Queries, u db.ScreenTrackMediaUpload) error {
	if u.Representation != "encrypted_v1" {
		return nil
	}
	row, err := q.GetMediaEncryption(ctx, u.ID)
	if err != nil {
		return err
	}
	if _, err = q.LockActiveSigningKey(ctx, row.SigningKeyID); store.IsMissing(err) {
		return fail(403, "signing_key_revoked", "The signing key is inactive. Keep your local file.")
	} else if err != nil {
		return err
	}
	_, err = media.VerifyEncryption(u, row, false)
	if err != nil {
		return conflict("invalid_signature", "The encrypted artifact claim no longer matches this upload.")
	}
	return nil
}
func (s *Server) mediaEncryption(_ http.ResponseWriter, r *http.Request) (response, error) {
	kind := r.PathValue("artifact")
	if kind != "fast" && kind != "screenshots" {
		return response{}, notFound()
	}
	if err := s.admitMediaRead(r); err != nil {
		return response{}, err
	}
	var result any
	err := s.mediaAuth(r, true, false, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
		u, err := q.ReadyMediaArtifact(ctx, db.ReadyMediaArtifactParams{WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, Artifact: kind})
		if err != nil {
			return err
		}
		if u.Representation != "encrypted_v1" {
			return notFound()
		}
		e, err := q.GetMediaEncryption(ctx, u.ID)
		if err != nil {
			return err
		}
		if _, err = media.VerifyEncryption(u, e, false); err != nil {
			return fail(503, "media_unavailable", "The encrypted descriptor is unavailable.")
		}
		result = map[string]any{"encryption": json.RawMessage(e.Descriptor), "public_key": encryptedmedia.JWK(e.PublicKey), "key_revoked_at": e.RevokedAt, "verification": u.Verification, "state": u.State}
		return q.AppendReviewAuditEvent(ctx, db.AppendReviewAuditEventParams{WorkspaceID: scope.workspace.ID, Action: "media.descriptor_read_authorized", TargetID: u.ID, SubjectID: scope.recording.AccountID})
	})
	return jsonResponse(200, result), err
}
func encryptedCreationBase(r *http.Request) string {
	return strings.TrimSuffix(r.URL.Path, "/encrypted-uploads") + "/uploads"
}
