package httpapi

import (
	"crypto/sha256"
	"mime"
	"net/http"
	"strings"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
)

// This is a signed provider protocol endpoint, never a browser-session mutation.
func (s *Server) backchannelLogout(r *http.Request) (response, error) {
	bad := func() (response, error) {
		return response{}, &failure{status: 400, code: "invalid_logout", detail: "The provider logout could not be verified."}
	}
	content, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || content != "application/x-www-form-urlencoded" || r.URL.RawQuery != "" || (r.ContentLength > 32<<10) {
		return bad()
	}
	r.Body = http.MaxBytesReader(nil, r.Body, 32<<10)
	if err = r.ParseForm(); err != nil || len(r.PostForm) != 1 || len(r.PostForm["logout_token"]) != 1 {
		return bad()
	}
	raw := r.PostForm.Get("logout_token")
	if strings.TrimSpace(raw) != raw || raw == "" {
		return bad()
	}
	event, err := s.provider.VerifyLogout(r.Context(), raw)
	if err != nil {
		return bad()
	}
	hash := sha256.Sum256([]byte(event.TokenID))
	err = s.db.Transaction(r.Context(), func(q *db.Queries) error {
		_, e := q.ApplyProviderLogout(r.Context(), db.ApplyProviderLogoutParams{Issuer: event.Issuer, ClientID: s.cfg.OIDCClientID, Subject: event.Subject, ProviderSid: event.SessionID, IssuedUnix: event.IssuedAt.Unix(), JtiHash: hash[:], ExpiresUnix: event.ExpiresAt.Unix()})
		return e
	})
	if err != nil {
		return response{}, err
	}
	return response{status: http.StatusOK}, nil
}
