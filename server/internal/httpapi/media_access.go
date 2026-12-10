package httpapi

import (
	"context"
	"crypto/sha256"
	"net/http"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
)

// One account bucket, shared by byte/descriptor reads and all sessions. This is
// admission for an HTTP request, not for each internal authorization pass.
// Exhausted buckets use a read-only check; the guarded upsert also bounds
// concurrent requests that observed capacity before the final slot was taken.
func (s *Server) admitMediaRead(r *http.Request) error {
	token := s.sessionHash(r)
	if token == nil {
		return unauthenticated()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	actor, err := s.db.Queries.SessionActor(ctx, token)
	if store.IsMissing(err) {
		return unauthenticated()
	}
	if err != nil {
		return err
	}
	bucket := sha256.Sum256([]byte("screen-track:rate:media_read:" + actor.ID.String()))
	state, err := s.db.Queries.MediaReadLimitState(ctx, db.MediaReadLimitStateParams{Bucket: bucket[:], MaxHits: 600})
	if err != nil && !store.IsMissing(err) {
		return err
	}
	if err == nil && state.Exhausted {
		return mediaReadLimited(state.ExpiresAt.Time)
	}
	_, err = s.db.Queries.ConsumeMediaReadLimit(ctx, db.ConsumeMediaReadLimitParams{Bucket: bucket[:], MaxHits: 600, WindowSeconds: 60})
	if !store.IsMissing(err) {
		return err
	}
	state, err = s.db.Queries.MediaReadLimitState(ctx, db.MediaReadLimitStateParams{Bucket: bucket[:], MaxHits: 600})
	if err != nil && !store.IsMissing(err) {
		return err
	}
	return mediaReadLimited(state.ExpiresAt.Time)
}

func mediaReadLimited(until time.Time) error {
	retry := max(1, min(60, int(time.Until(until).Seconds())+1))
	return &failure{status: 429, code: "rate_limited", detail: "Too many media requests. Try again shortly.", retry: retry}
}
