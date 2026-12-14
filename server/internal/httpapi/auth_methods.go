package httpapi

import (
	"net/http"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
)

func (s *Server) authOptions(_ *http.Request) (response, error) {
	return jsonResponse(200, map[string]bool{"email_signup_enabled": s.cfg.EmailSignupEnabled, "google_signup_enabled": s.cfg.GoogleAuthEnabled}), nil
}
func (s *Server) register(r *http.Request) (response, error) {
	return s.initiateAccount(r, identity.Registration, s.cfg.EmailSignupEnabled, "signup_unavailable")
}
func (s *Server) google(r *http.Request) (response, error) {
	return s.initiateAccount(r, identity.Google, s.cfg.GoogleAuthEnabled, "google_auth_unavailable")
}
func (s *Server) initiateAccount(r *http.Request, method identity.FlowMethod, enabled bool, code string) (response, error) {
	if _, err := readJSON[struct{}](r); err != nil {
		return response{}, err
	}
	if !enabled {
		return response{}, fail(503, code, "This account method is not available. You can still sign in.")
	}
	// All public initiation methods share the same peer admission bucket.
	if err := s.consumeRate(r.Context(), limit{"sign-in", 20, 10 * time.Minute}, s.peer(r)); err != nil {
		return response{}, err
	}
	return s.beginMethodFlow(r, nil, method, true)
}
