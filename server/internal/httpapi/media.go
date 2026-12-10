package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type mediaScope struct {
	actor     db.BindSessionRow
	workspace db.GetWorkspaceRow
	recording db.ScreenTrackRecording
}
type mediaEndpoint func(http.ResponseWriter, *http.Request) (response, error)

func (s *Server) mediaRoutes() {
	const base = "/api/v1/workspaces/{workspace}/recordings/{recording}"
	defaults := 18 * time.Second
	transfer, complete, delivery := defaults, defaults, defaults
	if s.media != nil {
		transfer = s.media.Config.UploadTimeout
		complete = s.media.Config.CompleteTimeout
		delivery = s.media.Config.DeliveryTimeout
	}
	s.mediaHandle("POST "+base+"/uploads", defaults, s.createMediaUpload)
	s.mediaHandle("POST "+base+"/encrypted-uploads", defaults, s.createEncryptedMediaUpload)
	s.mediaHandle("GET "+base+"/media/{artifact}/encryption", defaults, s.mediaEncryption)
	s.mediaHandle("GET "+base+"/uploads/{upload}", defaults, s.mediaProgress)
	s.mediaHandle("PUT "+base+"/uploads/{upload}/chunks/{offset}", transfer, s.writeMediaChunk)
	s.mediaHandle("POST "+base+"/uploads/{upload}/complete", complete, s.completeMediaUpload)
	s.mediaHandle("POST "+base+"/uploads/{upload}/cancel", defaults, s.cancelMediaUpload)
	s.mediaHandle("GET "+base+"/media/{artifact}", delivery, s.deliverMedia)
	s.mediaHandle("DELETE "+base+"/media/{artifact}", defaults, s.deleteMedia)
}

func (s *Server) mediaHandle(pattern string, timeout time.Duration, run mediaEndpoint) {
	s.transferTimeouts[pattern] = timeout
	s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		if s.media == nil {
			writeProblem(w, w.Header().Get("X-Request-ID"), &failure{status: 503, code: "media_unavailable", detail: "Private media is not configured. Keep your local file."})
			return
		}
		if timeout > 18*time.Second {
			controller := http.NewResponseController(w)
			deadline := time.Now().Add(timeout)
			if err := controller.SetReadDeadline(deadline); err != nil {
				writeProblem(w, w.Header().Get("X-Request-ID"), classify(err))
				return
			}
			if err := controller.SetWriteDeadline(deadline); err != nil {
				writeProblem(w, w.Header().Get("X-Request-ID"), classify(err))
				return
			}
			stop := context.AfterFunc(r.Context(), func() { _ = controller.SetReadDeadline(time.Now()); _ = controller.SetWriteDeadline(time.Now()) })
			defer stop()
		}
		res, err := run(w, r)
		if err != nil {
			if errors.Is(err, media.ErrBusy) {
				err = &failure{status: 409, code: "upload_busy", detail: "Retry this upload operation using the same request ID.", retry: 1}
			}
			if errors.Is(err, media.ErrDigest) {
				err = conflict("chunk_checksum_mismatch", "The supplied bytes do not match the checksum. Keep your local file.")
			}
			if errors.Is(err, media.ErrLength) {
				err = conflict("upload_length_mismatch", "The supplied bytes do not match the expected length.")
			}
			if errors.Is(err, media.ErrStoragePressure) {
				err = &failure{status: 507, code: "storage_pressure", detail: "Private storage is temporarily full. Keep your local file and retry.", retry: 60}
			} else if media.IsStorageFailure(err) {
				err = fail(503, "storage_unavailable", "Private storage is temporarily unavailable. Keep your local file.")
			}
			problem := classify(err)
			if problem.status >= 500 {
				s.log.Error("media request failed", "route", pattern, "class", errorClass(err))
			}
			writeProblem(w, w.Header().Get("X-Request-ID"), problem)
			return
		}
		if res.status == 0 {
			return
		} // delivery has already streamed its bounded response
		for key, values := range res.headers {
			for _, value := range values {
				w.Header().Add(key, value)
			}
		}
		var raw []byte
		if res.body != nil {
			raw, err = json.Marshal(res.body)
			if err != nil {
				writeProblem(w, w.Header().Get("X-Request-ID"), classify(err))
				return
			}
			raw = append(raw, '\n')
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Length", strconv.Itoa(len(raw)))
		}
		w.WriteHeader(res.status)
		if r.Method != "HEAD" && raw != nil {
			_, _ = w.Write(raw)
		}
	})
}

// All callbacks are SQL-only. File/network/probe work belongs between calls.
func (s *Server) mediaAuth(r *http.Request, write, own bool, run func(context.Context, pgx.Tx, *db.Queries, mediaScope) error) error {
	token := s.sessionHash(r)
	if token == nil {
		return unauthenticated()
	}
	workspace, err := parseID(r.PathValue("workspace"))
	if err != nil {
		return err
	}
	recording, err := parseID(r.PathValue("recording"))
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	tx, err := s.db.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = tx.Rollback(cleanup)
	}()
	if _, err = tx.Exec(ctx, "SET LOCAL statement_timeout='3s'"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "SET LOCAL lock_timeout='2s'"); err != nil {
		return err
	}
	q := db.New(tx)
	actor, err := q.BindSession(ctx, token)
	if store.IsMissing(err) {
		return unauthenticated()
	}
	if err != nil {
		return err
	}
	if err = q.ScopeWorkspace(ctx, workspace); err != nil {
		return err
	}
	w, err := q.GetWorkspace(ctx, workspace)
	if err != nil {
		return err
	}
	if write {
		if err = q.LockWorkspace(ctx, workspace); err != nil {
			return err
		}
		w, err = q.GetWorkspace(ctx, workspace)
		if err != nil {
			return err
		}
	}
	if err = isBusiness(w); err != nil {
		return err
	}
	rec, err := q.GetRecording(ctx, db.GetRecordingParams{WorkspaceID: workspace, ID: recording})
	if err != nil {
		return err
	}
	if own {
		if rec.AccountID != actor.ID {
			return notFound()
		}
		eligible, err := q.MediaEligibility(ctx, db.MediaEligibilityParams{PWorkspace: workspace, PRecording: recording, PAccount: actor.ID})
		if err != nil {
			return err
		}
		if !eligible {
			return conflict("recording_ineligible", "Only your eligible locally finalized business recording can be uploaded. Keep the local file.")
		}
	}
	if err = run(ctx, tx, q, mediaScope{actor, w, rec}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func mediaFingerprint(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		panic("invalid media fingerprint input")
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}
func mediaDigest(value string) bool {
	if len(value) != 64 || strings.ToLower(value) != value {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}
func mediaID(value string) (pgtype.UUID, error) {
	id, err := parseID(value)
	if err != nil || id.String() != value {
		return pgtype.UUID{}, invalid("Use a canonical UUID request identifier.")
	}
	return id, nil
}

func mediaClaim(ctx context.Context, q *db.Queries, id pgtype.UUID, u db.ScreenTrackMediaUpload, operation string, offset int64, fingerprint string) (db.ScreenTrackMediaRequest, error) {
	row, err := q.InsertMediaRequest(ctx, db.InsertMediaRequestParams{RequestID: id, UploadID: u.ID, Operation: operation, ByteOffset: offset, Fingerprint: fingerprint, Generation: u.Generation})
	if store.IsMissing(err) {
		row, err = q.GetMediaRequest(ctx, id)
	}
	if store.IsMissing(err) || err == nil && (row.UploadID != u.ID || row.Operation != operation || row.Fingerprint != fingerprint || row.ByteOffset != offset) {
		return row, conflict("idempotency_conflict", "Reuse the original request ID only with its original operation and metadata.")
	}
	return row, err
}

func mediaLookup(ctx context.Context, q *db.Queries, scope mediaScope, id pgtype.UUID, lock bool) (db.ScreenTrackMediaUpload, error) {
	var u db.ScreenTrackMediaUpload
	var err error
	if lock {
		u, err = q.LockMediaUpload(ctx, db.LockMediaUploadParams{WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, ID: id})
	} else {
		u, err = q.GetMediaUpload(ctx, db.GetMediaUploadParams{WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, ID: id})
	}
	if err == nil && u.AccountID != scope.actor.ID {
		return u, notFound()
	}
	return u, err
}

type mediaIntent struct {
	RequestID   string         `json:"request_id"`
	Artifact    string         `json:"artifact"`
	ContentType string         `json:"content_type"`
	TotalBytes  int64          `json:"total_bytes"`
	SHA256      string         `json:"sha256"`
	Manifest    media.Manifest `json:"manifest"`
	encrypted   *encryptedmedia.Descriptor
}

func mediaCreation(u db.ScreenTrackMediaUpload, generation int64, base string) response {
	res := jsonResponse(201, map[string]any{"id": u.ID, "artifact": u.Artifact, "generation": generation, "chunk_bytes": u.ChunkBytes, "expires_at": u.ExpiresAt})
	res.headers = http.Header{"Location": []string{base + "/" + u.ID.String()}}
	return res
}

func (s *Server) createMediaUpload(_ http.ResponseWriter, r *http.Request) (response, error) {
	body, err := readJSON[mediaIntent](r)
	if err != nil {
		return response{}, err
	}
	return s.createMediaIntent(r, body)
}

func (s *Server) createMediaIntent(r *http.Request, body mediaIntent) (response, error) {
	request, err := mediaID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	representation := "plaintext"
	if body.encrypted != nil {
		representation = "encrypted_v1"
	}
	base := r.URL.Path
	if body.encrypted != nil {
		base = encryptedCreationBase(r)
	}
	if body.Artifact != "fast" && body.Artifact != "screenshots" {
		return response{}, invalid("Use fast or screenshots for artifact.")
	}
	if body.encrypted == nil && body.ContentType != "video/mp4" && body.ContentType != "video/webm" {
		return response{}, fail(415, "unsupported_media", "Use an encoded MP4 or WebM timelapse.")
	}
	if body.encrypted == nil && (!mediaDigest(body.SHA256) || body.Manifest.Width < 1 || body.Manifest.Width > 7680 || body.Manifest.Height < 1 || body.Manifest.Height > 4320 || int64(body.Manifest.Width)*int64(body.Manifest.Height) > 33177600 || body.Manifest.DurationMS < 1 || body.Manifest.DurationMS > 86400000) {
		return response{}, invalid("Provide SHA-256 and valid output dimensions/duration.")
	}
	if body.TotalBytes < 1 {
		return response{}, invalid("Provide a positive total_bytes.")
	}
	if body.TotalBytes > s.media.Config.MaxFileBytes || body.TotalBytes > s.media.Config.ChunkBytes*4096 {
		return response{}, fail(413, "media_too_large", "The artifact exceeds the configured file/chunk limit. Keep your local file.")
	}
	var result response
	err = s.media.WithDiskLock(r.Context(), func() error {
		available, diskErr := s.media.Storage.FreeBytes()
		return s.mediaAuth(r, true, true, func(ctx context.Context, tx pgx.Tx, q *db.Queries, scope mediaScope) error {
			if scope.recording.Mode != "both" && scope.recording.Mode != body.Artifact {
				return invalid("The artifact does not match this recording's requested mode.")
			}
			if body.encrypted == nil && scope.recording.MediaProtection != "legacy_plaintext" {
				return conflict("encrypted_media_required", "This recording requires the encrypted final-media path. Keep your local file.")
			}
			if body.encrypted != nil {
				if scope.recording.MediaProtection != "encrypted_v1" {
					return conflict("media_protection_conflict", "This legacy recording retains its original media protection.")
				}
				d := body.encrypted
				if d.AccountID != scope.actor.ID.String() || d.WorkspaceID != scope.workspace.ID.String() || d.RecordingID != scope.recording.ID.String() || d.ArtifactID != request.String() || d.Artifact != body.Artifact || d.Generation != 1 {
					return invalid("The signed artifact context must match this account, workspace, recording and creation intent.")
				}
				signer, err := q.LockActiveSigningKey(ctx, d.SigningKeyID)
				if store.IsMissing(err) {
					return fail(403, "signing_key_revoked", "Enroll an active account signing key before uploading.")
				}
				if err != nil {
					return err
				}
				if err = d.Verify(signer.PublicKey); err != nil {
					return invalid("The artifact signature is invalid.")
				}
			}
			parts := []any{scope.workspace.ID, scope.recording.ID, body}
			if body.encrypted != nil {
				parts = append(parts, body.encrypted)
			}
			fingerprint := mediaFingerprint(parts)
			if err := q.LockMediaBudget(ctx); err != nil {
				return err
			}
			prior, err := q.GetMediaRequest(ctx, request)
			if err == nil {
				if prior.Operation != "create" || prior.Fingerprint != fingerprint {
					return conflict("idempotency_conflict", "Request ID was already used with different immutable metadata.")
				}
				u, err := mediaLookup(ctx, q, scope, prior.UploadID, false)
				if err != nil {
					return err
				}
				result = mediaCreation(u, prior.Generation, base)
				return nil
			}
			if !store.IsMissing(err) {
				return err
			}
			usage, err := q.MediaReservations(ctx)
			if err != nil {
				return err
			}
			reserve := 2*body.TotalBytes + s.media.Config.ChunkBytes
			if usage.GlobalOpen >= int64(s.media.Config.MaxUploads) || usage.AccountOpen >= int64(s.media.Config.MaxAccountUploads) || reserve > s.media.Config.StagingBytes-usage.StagingBytes || body.TotalBytes > s.media.Config.StorageBytes-usage.StorageBytes {
				return &failure{status: 429, code: "media_capacity", detail: "Private media capacity is temporarily exhausted. Keep your local file and retry.", retry: 60}
			}
			if diskErr != nil {
				return media.ErrStorageUnavailable
			}
			if reserve > available-s.media.Config.MinFreeBytes-usage.StagingBytes {
				return media.ErrStoragePressure
			}
			u, err := q.CreateMediaUpload(ctx, db.CreateMediaUploadParams{ID: media.NewID(), WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, RequestID: request, Artifact: body.Artifact, ContentType: body.ContentType, Representation: representation, TotalBytes: body.TotalBytes, Sha256: body.SHA256, ManifestWidth: body.Manifest.Width, ManifestHeight: body.Manifest.Height, ManifestDurationMs: body.Manifest.DurationMS, ChunkBytes: s.media.Config.ChunkBytes, StagingReservedBytes: reserve, StorageReservedBytes: body.TotalBytes, ExpiresAt: stamp(time.Now().Add(s.media.Config.UploadTTL))})
			if err != nil {
				return err
			}
			if body.encrypted != nil {
				raw, err := json.Marshal(body.encrypted)
				if err != nil {
					return err
				}
				if err = q.InsertMediaEncryption(ctx, db.InsertMediaEncryptionParams{UploadID: u.ID, SigningKeyID: body.encrypted.SigningKeyID, SignedGeneration: body.encrypted.Generation, Descriptor: raw}); err != nil {
					return err
				}
			}
			if _, err = mediaClaim(ctx, q, request, u, "create", 0, fingerprint); err != nil {
				return err
			}
			if err = s.media.Enqueue(ctx, tx, u, "expire", u.ExpiresAt.Time); err != nil {
				return err
			}
			result = mediaCreation(u, u.Generation, base)
			return nil
		})
	})
	return result, err
}

func mediaProgressView(u db.ScreenTrackMediaUpload) map[string]any {
	return map[string]any{
		"id": u.ID, "request_id": u.RequestID, "artifact": u.Artifact, "generation": u.Generation, "state": u.State,
		"total_bytes": u.TotalBytes, "received_bytes": u.ReceivedBytes, "chunk_bytes": u.ChunkBytes, "sha256": u.Sha256,
		"representation": u.Representation, "verification": u.Verification,
		"content_type": u.ContentType, "expires_at": u.ExpiresAt, "rejection_code": u.RejectionCode,
		"manifest": media.Manifest{Width: u.ManifestWidth, Height: u.ManifestHeight, DurationMS: u.ManifestDurationMs},
	}
}
func (s *Server) mediaProgress(_ http.ResponseWriter, r *http.Request) (response, error) {
	id, err := mediaID(r.PathValue("upload"))
	if err != nil {
		return response{}, err
	}
	var u db.ScreenTrackMediaUpload
	var descriptor json.RawMessage
	err = s.mediaAuth(r, false, true, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
		var err error
		u, err = mediaLookup(ctx, q, scope, id, false)
		if err == nil && u.Representation == "encrypted_v1" {
			e, loadErr := q.GetMediaEncryption(ctx, u.ID)
			if loadErr != nil {
				return loadErr
			}
			descriptor = json.RawMessage(e.Descriptor)
		}
		return err
	})
	view := mediaProgressView(u)
	if descriptor != nil {
		view["encryption"] = descriptor
	}
	return jsonResponse(200, view), err
}

func (s *Server) writeMediaChunk(_ http.ResponseWriter, r *http.Request) (response, error) {
	id, err := mediaID(r.PathValue("upload"))
	if err != nil {
		return response{}, err
	}
	request, err := mediaID(r.Header.Get("X-Upload-Request-ID"))
	if err != nil {
		return response{}, err
	}
	offset, err := strconv.ParseInt(r.PathValue("offset"), 10, 64)
	if err != nil || offset < 0 {
		return response{}, conflict("upload_offset_conflict", "Use a nonnegative chunk offset within the advertised file.")
	}
	if r.ContentLength < 0 {
		return response{}, fail(411, "length_required", "Send Content-Length for each chunk.")
	}
	if r.ContentLength > s.media.Config.ChunkBytes {
		return response{}, fail(413, "chunk_too_large", "This chunk exceeds the advertised limit.")
	}
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		return response{}, fail(415, "unsupported_media", "Chunk bodies must be application/octet-stream.")
	}
	digest := r.Header.Get("X-Chunk-SHA256")
	if !mediaDigest(digest) {
		return response{}, invalid("Provide X-Chunk-SHA256.")
	}
	err = s.media.WithLock(r.Context(), id.String(), func() error {
		var u db.ScreenTrackMediaUpload
		var chunk db.ScreenTrackMediaChunk
		fp := mediaFingerprint([]any{"chunk", id, offset, r.ContentLength, digest})
		err := s.mediaAuth(r, true, true, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
			var err error
			u, err = mediaLookup(ctx, q, scope, id, true)
			if err != nil {
				return err
			}
			if err = ensureEncryptedWritable(ctx, q, u); err != nil {
				return err
			}
			if offset%u.ChunkBytes != 0 || offset >= u.TotalBytes || r.ContentLength != min(u.ChunkBytes, u.TotalBytes-offset) {
				return conflict("upload_offset_conflict", "Use the authoritative next offset and exact chunk length.")
			}
			chunk, err = q.GetMediaChunk(ctx, db.GetMediaChunkParams{UploadID: id, ByteOffset: offset})
			if err == nil {
				if chunk.Sha256 != digest || chunk.LengthBytes != r.ContentLength || chunk.RequestID != request {
					return conflict("chunk_conflict", "The chunk offset was already claimed with different bytes or request ID.")
				}
			} else if store.IsMissing(err) {
				if u.State != "uploading" || offset != u.ReceivedBytes || time.Now().After(u.ExpiresAt.Time) {
					return conflict("upload_offset_conflict", "Inspect upload progress before retrying this offset.")
				}
				chunk, err = q.InsertMediaChunk(ctx, db.InsertMediaChunkParams{UploadID: id, ByteOffset: offset, LengthBytes: r.ContentLength, Sha256: digest, RequestID: request})
				if err != nil {
					return err
				}
			} else {
				return err
			}
			if !chunk.Committed && (u.State != "uploading" || offset != u.ReceivedBytes || time.Now().After(u.ExpiresAt.Time)) {
				return conflict("upload_closed", "This upload no longer accepts bytes. Keep your local file.")
			}
			_, err = mediaClaim(ctx, q, request, u, "chunk", offset, fp)
			return err
		})
		if err != nil {
			return err
		}
		if err = s.media.Storage.WriteChunk(r.Context(), media.ObjectFor(u), media.Chunk{Offset: offset, Length: chunk.LengthBytes, SHA256: chunk.Sha256}, r.Body, chunk.Committed); err != nil {
			return err
		}
		return s.mediaAuth(r, true, true, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
			current, err := mediaLookup(ctx, q, scope, id, true)
			if err != nil {
				return err
			}
			if err = ensureEncryptedWritable(ctx, q, current); err != nil {
				return err
			}
			if chunk.Committed {
				return nil
			}
			if current.State != "uploading" || current.Generation != u.Generation {
				return conflict("upload_closed", "Upload state changed during transfer. Keep your local file.")
			}
			if err = q.CommitMediaChunk(ctx, db.CommitMediaChunkParams{UploadID: id, ByteOffset: offset}); err != nil {
				return err
			}
			_, err = q.AdvanceMediaUpload(ctx, db.AdvanceMediaUploadParams{UploadID: id, ExpectedOffset: offset, ChunkLength: chunk.LengthBytes})
			return err
		})
	})
	return noContent(), err
}

type mediaAction struct {
	RequestID string `json:"request_id"`
}

func (s *Server) completeMediaUpload(_ http.ResponseWriter, r *http.Request) (response, error) {
	id, err := mediaID(r.PathValue("upload"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[mediaAction](r)
	if err != nil {
		return response{}, err
	}
	request, err := mediaID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	fp := mediaFingerprint([]any{"complete", id})
	var generation int64
	err = s.media.WithLock(r.Context(), id.String(), func() error {
		var u db.ScreenTrackMediaUpload
		var chunks []db.ScreenTrackMediaChunk
		replay := false
		err := s.mediaAuth(r, true, true, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
			var err error
			u, err = mediaLookup(ctx, q, scope, id, true)
			if err != nil {
				return err
			}
			if err = ensureEncryptedWritable(ctx, q, u); err != nil {
				return err
			}
			old, err := q.GetMediaRequest(ctx, request)
			if err == nil {
				if old.UploadID != id || old.Operation != "complete" || old.Fingerprint != fp {
					return conflict("idempotency_conflict", "Request ID belongs to another operation.")
				}
				generation = old.Generation
				replay = true
				return nil
			}
			if !store.IsMissing(err) {
				return err
			}
			if u.State != "uploading" || time.Now().After(u.ExpiresAt.Time) {
				return conflict("upload_closed", "This upload no longer accepts completion. Inspect its progress; keep your local file.")
			}
			if u.ReceivedBytes != u.TotalBytes {
				return conflict("upload_incomplete", "Upload every chunk before completion.")
			}
			chunks, err = q.ListMediaChunks(ctx, id)
			if err != nil {
				return err
			}
			if len(chunks) > 4096 {
				return conflict("upload_incomplete", "Chunk manifest exceeds the bound.")
			}
			return nil
		})
		if err != nil || replay {
			return err
		}
		parts := make([]media.Chunk, len(chunks))
		for i, chunk := range chunks {
			parts[i] = media.Chunk{Offset: chunk.ByteOffset, Length: chunk.LengthBytes, SHA256: chunk.Sha256}
		}
		if err = s.media.Storage.Assemble(r.Context(), media.ObjectFor(u), parts); err != nil {
			if errors.Is(err, media.ErrDigest) || errors.Is(err, media.ErrLength) {
				stateErr := s.mediaAuth(r, true, true, func(ctx context.Context, tx pgx.Tx, q *db.Queries, scope mediaScope) error {
					current, err := mediaLookup(ctx, q, scope, id, true)
					if err != nil {
						return err
					}
					if current.State != "uploading" || current.Generation != u.Generation {
						return conflict("upload_closed", "Upload state changed.")
					}
					current, err = q.RejectMediaUpload(ctx, db.RejectMediaUploadParams{ID: id, RejectionCode: "checksum_mismatch"})
					if err != nil {
						return err
					}
					return s.media.Enqueue(ctx, tx, current, "cleanup", time.Time{})
				})
				if stateErr != nil {
					return stateErr
				}
				return conflict("upload_checksum_mismatch", "Assembled length or SHA-256 differs. Keep your local file and create a new intent.")
			}
			return err
		}
		return s.mediaAuth(r, true, true, func(ctx context.Context, tx pgx.Tx, q *db.Queries, scope mediaScope) error {
			current, err := mediaLookup(ctx, q, scope, id, true)
			if err != nil {
				return err
			}
			if err = ensureEncryptedWritable(ctx, q, current); err != nil {
				return err
			}
			if current.State != "uploading" || current.Generation != u.Generation {
				return conflict("upload_closed", "Upload state changed during completion.")
			}
			claim, err := mediaClaim(ctx, q, request, current, "complete", 0, fp)
			if err != nil {
				return err
			}
			current, err = q.QueueMediaUpload(ctx, id)
			if err != nil {
				return err
			}
			if err = s.media.Enqueue(ctx, tx, current, "validate", time.Time{}); err != nil {
				return err
			}
			generation = claim.Generation
			return nil
		})
	})
	return jsonResponse(202, map[string]any{"id": id, "generation": generation}), err
}

func (s *Server) cancelMediaUpload(_ http.ResponseWriter, r *http.Request) (response, error) {
	id, err := mediaID(r.PathValue("upload"))
	if err != nil {
		return response{}, err
	}
	body, err := readJSON[mediaAction](r)
	if err != nil {
		return response{}, err
	}
	request, err := mediaID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	fp := mediaFingerprint([]any{"cancel", id})
	err = s.mediaAuth(r, true, true, func(ctx context.Context, tx pgx.Tx, q *db.Queries, scope mediaScope) error {
		u, err := mediaLookup(ctx, q, scope, id, true)
		if err != nil {
			return err
		}
		old, err := q.GetMediaRequest(ctx, request)
		if err == nil {
			if old.UploadID != id || old.Operation != "cancel" || old.Fingerprint != fp {
				return conflict("idempotency_conflict", "Request ID belongs to another operation.")
			}
			return nil
		}
		if !store.IsMissing(err) {
			return err
		}
		if u.State == "ready" || u.State == "cancelled" {
			return conflict("upload_closed", "A completed or cancelled upload cannot be cancelled with a new request ID.")
		}
		u, err = q.CancelMediaUpload(ctx, id)
		if err != nil {
			return err
		}
		if _, err = mediaClaim(ctx, q, request, u, "cancel", 0, fp); err != nil {
			return err
		}
		return s.media.Enqueue(ctx, tx, u, "cleanup", time.Time{})
	})
	return noContent(), err
}

func (s *Server) deliverMedia(w http.ResponseWriter, r *http.Request) (response, error) {
	kind := r.PathValue("artifact")
	if kind != "fast" && kind != "screenshots" {
		return response{}, notFound()
	}
	if err := s.admitMediaRead(r); err != nil {
		return response{}, err
	}
	var u db.ScreenTrackMediaUpload
	load := func(expected, audit bool) error {
		return s.mediaAuth(r, expected, false, func(ctx context.Context, _ pgx.Tx, q *db.Queries, scope mediaScope) error {
			current, err := q.ReadyMediaArtifact(ctx, db.ReadyMediaArtifactParams{WorkspaceID: scope.workspace.ID, RecordingID: scope.recording.ID, Artifact: kind})
			if err != nil {
				return err
			}
			if current.State != "ready" {
				return fail(503, "media_unavailable", "Validated media is temporarily unavailable.")
			}
			if current.Representation == "encrypted_v1" {
				e, err := q.GetMediaEncryption(ctx, current.ID)
				if err != nil {
					return err
				}
				if _, err = media.VerifyEncryption(current, e, false); err != nil {
					return fail(503, "media_unavailable", "The encrypted artifact claim is unavailable.")
				}
			}
			if expected && (u.ID != current.ID || u.Generation != current.Generation) {
				return notFound()
			}
			u = current
			if audit {
				return q.AppendReviewAuditEvent(ctx, db.AppendReviewAuditEventParams{WorkspaceID: scope.workspace.ID, Action: "media.read_authorized", TargetID: current.ID, SubjectID: scope.recording.AccountID})
			}
			return nil
		})
	}
	if err := load(false, false); err != nil {
		return response{}, err
	}
	file, err := s.media.Storage.Open(media.ObjectFor(u))
	if err != nil {
		if stateErr := load(true, false); stateErr != nil {
			return response{}, stateErr
		}
		return response{}, fail(503, "media_unavailable", "Validated media is temporarily unavailable.")
	}
	defer file.Close()
	// Linearize authorization after opening: deletion before this check returns404;
	// deletion afterward may unlink the name but this immutable descriptor finishes.
	if err := load(true, true); err != nil {
		return response{}, err
	}
	if strings.Contains(r.Header.Get("Range"), ",") {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", u.TotalBytes))
		w.WriteHeader(416)
		return response{}, nil
	}
	extension := ".mp4"
	disposition := "inline"
	if u.Representation == "encrypted_v1" {
		extension = ".ste1"
		disposition = "attachment"
	}
	if u.ContentType == "video/webm" {
		extension = ".webm"
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", u.ContentType)
	w.Header().Set("ETag", "\""+u.Sha256+"\"")
	w.Header().Set("Content-Disposition", disposition+"; filename=\""+kind+extension+"\"")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, kind+extension, u.CreatedAt.Time, file)
	return response{}, nil
}
