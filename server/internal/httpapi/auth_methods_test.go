package httpapi

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
)

func TestAuthMethodsDisabledBoundary(t *testing.T) {
	s := New(config.Config{Origin: "http://localhost:5173"}, nil, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/auth/options", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"email_signup_enabled":false`) || !strings.Contains(w.Body.String(), `"google_signup_enabled":false`) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("options: status=%d body=%s", w.Code, w.Body.String())
	}
	for _, path := range []string{"/api/v1/auth/register", "/api/v1/auth/google"} {
		for _, tc := range []struct {
			body, origin string
			status       int
		}{
			{"{}", "http://localhost:5173", 503}, {"null", "http://localhost:5173", 400}, {"[]", "http://localhost:5173", 400}, {`{"provider":"evil"}`, "http://localhost:5173", 400}, {"{} {}", "http://localhost:5173", 400}, {"{}", "", 403}, {"{}", "http://foreign.example", 403},
		} {
			r := httptest.NewRequest("POST", path, strings.NewReader(tc.body))
			r.Header.Set("Origin", tc.origin)
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			s.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Errorf("%s body=%s status=%d want=%d", path, tc.body, w.Code, tc.status)
			}
		}
	}
}
