package httpapi

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
)

func signingKeyView(k db.ScreenTrackMediaSigningKey) any {
	return map[string]any{"key_id": k.KeyID, "public_key": encryptedmedia.JWK(k.PublicKey), "created_at": k.CreatedAt, "revoked_at": k.RevokedAt}
}
func (s *Server) signingChallenge(r *http.Request, q *db.Queries, a db.BindSessionRow) (response, error) {
	if err := needElevation(a); err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		RequestID string                   `json:"request_id"`
		PublicKey encryptedmedia.PublicKey `json:"public_key"`
	}](r)
	if err != nil {
		return response{}, err
	}
	request, err := mediaID(body.RequestID)
	if err != nil {
		return response{}, err
	}
	public, err := body.PublicKey.Bytes()
	if err != nil {
		return response{}, invalid("Use a public-only Ed25519 JWK. Never send private keys.")
	}
	ctx := r.Context()
	token := s.sessionHash(r)
	keyID := encryptedmedia.KeyID(public)
	if err = q.LockSigningAccount(ctx); err != nil {
		return response{}, err
	}
	if err = q.PurgeSigningChallenges(ctx); err != nil {
		return response{}, err
	}
	c, err := q.SigningChallengeByRequest(ctx, request)
	if err == nil {
		if c.KeyID != keyID || !bytes.Equal(c.SessionHash, token) || !bytes.Equal(c.PublicKey, public) {
			return response{}, conflict("idempotency_conflict", "Challenge request ID belongs to different key or session.")
		}
	} else if store.IsMissing(err) {
		limits, e := q.SigningLimits(ctx)
		if e != nil {
			return response{}, e
		}
		if limits.LiveChallenges >= 5 || limits.RetainedChallenges >= 64 {
			return response{}, &failure{status: 429, code: "signing_challenge_limit", detail: "Wait for enrollment challenges to expire before retrying.", retry: 300}
		}
		nonce := make([]byte, 32)
		if _, err = rand.Read(nonce); err != nil {
			return response{}, err
		}
		c, err = q.CreateSigningChallenge(ctx, db.CreateSigningChallengeParams{ID: media.NewID(), RequestID: request, SessionHash: token, KeyID: keyID, PublicKey: public, Nonce: nonce})
	}
	if err != nil {
		return response{}, err
	}
	raw, err := encryptedmedia.EnrollmentBytes(c.ID.String(), a.ID.String(), c.KeyID, c.PublicKey, c.Nonce, c.ExpiresAt.Time.Unix())
	if err != nil {
		return response{}, err
	}
	return jsonResponse(201, map[string]any{"id": c.ID, "account_id": a.ID, "key_id": c.KeyID, "public_key": encryptedmedia.JWK(c.PublicKey), "nonce": base64.RawURLEncoding.EncodeToString(c.Nonce), "expires_at": c.ExpiresAt, "proof_bytes": base64.RawURLEncoding.EncodeToString(raw)}), nil
}
func (s *Server) enrollSigningKey(r *http.Request, q *db.Queries, a db.BindSessionRow) (response, error) {
	if err := needElevation(a); err != nil {
		return response{}, err
	}
	body, err := readJSON[struct {
		ChallengeID string `json:"challenge_id"`
		Signature   string `json:"signature"`
	}](r)
	if err != nil {
		return response{}, err
	}
	id, err := mediaID(body.ChallengeID)
	if err != nil {
		return response{}, err
	}
	sig, err := encryptedmedia.Decode(body.Signature, 64, 64)
	if err != nil {
		return response{}, invalid("Use an Ed25519 proof signature.")
	}
	ctx := r.Context()
	if err = q.LockSigningAccount(ctx); err != nil {
		return response{}, err
	}
	c, err := q.LockSigningChallenge(ctx, db.LockSigningChallengeParams{ID: id, SessionHash: s.sessionHash(r)})
	if err != nil {
		return response{}, err
	}
	if c.ConsumedAt.Valid || !c.ExpiresAt.Time.After(time.Now()) {
		return response{}, conflict("challenge_closed", "Start a new fresh-authenticated enrollment challenge.")
	}
	raw, err := encryptedmedia.EnrollmentBytes(c.ID.String(), a.ID.String(), c.KeyID, c.PublicKey, c.Nonce, c.ExpiresAt.Time.Unix())
	if err != nil || !ed25519.Verify(ed25519.PublicKey(c.PublicKey), raw, sig) {
		return response{}, invalid("The enrollment proof is invalid.")
	}
	key, err := q.OwnSigningKey(ctx, c.KeyID)
	if err == nil {
		if key.RevokedAt.Valid {
			return response{}, conflict("signing_key_revoked", "A revoked key identifier cannot be enrolled again. Generate a new signing key.")
		}
	} else if store.IsMissing(err) {
		limits, e := q.SigningLimits(ctx)
		if e != nil {
			return response{}, e
		}
		if limits.ActiveKeys >= 16 || limits.TotalKeys >= 64 {
			return response{}, conflict("signing_key_limit", "The account signing-key limit was reached.")
		}
		key, err = q.InsertSigningKey(ctx, db.InsertSigningKeyParams{KeyID: c.KeyID, PublicKey: c.PublicKey})
		if store.IsMissing(err) {
			return response{}, conflict("signing_key_unavailable", "This key identifier is not available for enrollment.")
		}
	}
	if err != nil {
		return response{}, err
	}
	if err = q.ConsumeSigningChallenge(ctx, c.ID); err != nil {
		return response{}, err
	}
	return jsonResponse(201, signingKeyView(key)), nil
}
func listSigningKeys(r *http.Request, q *db.Queries, _ db.BindSessionRow) (response, error) {
	keys, err := q.ListSigningKeys(r.Context())
	if err != nil {
		return response{}, err
	}
	items := make([]any, 0, len(keys))
	for _, k := range keys {
		items = append(items, signingKeyView(k))
	}
	return jsonResponse(200, map[string]any{"items": items}), nil
}
func revokeSigningKey(r *http.Request, q *db.Queries, a db.BindSessionRow) (response, error) {
	if err := needElevation(a); err != nil {
		return response{}, err
	}
	id := r.PathValue("key")
	if _, err := encryptedmedia.Digest(id); err != nil {
		return response{}, notFound()
	}
	if err := q.LockSigningAccount(r.Context()); err != nil {
		return response{}, err
	}
	_, err := q.RevokeSigningKey(r.Context(), id)
	return noContent(), err
}
