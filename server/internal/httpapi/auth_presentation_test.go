package httpapi

import (
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
)

func TestAuthFailureDocumentBoundary(t *testing.T) {
	for _, tc := range []struct {
		name, mode, dest, accept string
		cause                    error
		want                     bool
	}{
		{"document", "navigate", "document", "text/html,application/xhtml+xml", identity.ErrVerification, true},
		{"wrapped document", "navigate", "document", "text/html", errors.Join(errors.New("private provider detail"), identity.ErrVerification), true},
		{"HTML explicitly refused", "navigate", "document", "application/json,text/html;q=0", identity.ErrVerification, false},
		{"JSON API", "navigate", "document", "application/json", identity.ErrVerification, false},
		{"fetch", "cors", "empty", "text/html", identity.ErrVerification, false},
		{"missing metadata", "", "", "text/html", identity.ErrVerification, false},
		{"database", "navigate", "document", "text/html", errors.New("database unavailable"), false},
		{"success", "navigate", "document", "text/html", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/api/v1/auth/callback", nil)
			r.Header.Set("Sec-Fetch-Mode", tc.mode)
			r.Header.Set("Sec-Fetch-Dest", tc.dest)
			r.Header.Set("Accept", tc.accept)
			if signInRecoveryDocument(r, tc.cause) != tc.want {
				t.Fatal("wrong presentation boundary")
			}
		})
	}
}
