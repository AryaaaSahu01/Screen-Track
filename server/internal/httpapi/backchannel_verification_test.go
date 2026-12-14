package httpapi

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
)

func signedLogout(t *testing.T, p *testIssuer, claims map[string]any) string {
	t.Helper()
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"integration-key","typ":"logout+jwt"}`))
	body, _ := json.Marshal(claims)
	payload := header + "." + base64.RawURLEncoding.EncodeToString(body)
	digest := sha256.Sum256([]byte(payload))
	sig, err := rsa.SignPKCS1v15(rand.Reader, p.key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return payload + "." + base64.RawURLEncoding.EncodeToString(sig)
}
func TestBackchannelVerifiedClaims(t *testing.T) {
	issuer := newTestIssuer(t)
	provider, err := identity.Open(t.Context(), config.Config{Origin: testOrigin, OIDCIssuer: issuer.server.URL, OIDCClientID: testClientID, OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	base := map[string]any{"iss": issuer.server.URL, "aud": testClientID, "sub": "subject", "sid": "provider-session", "jti": "logout-event", "iat": now.Unix(), "exp": now.Add(time.Minute).Unix(), "events": map[string]any{"http://schemas.openid.net/event/backchannel-logout": map[string]any{}}}
	for _, tc := range []struct {
		name   string
		change func(map[string]any)
		valid  bool
	}{
		{"valid", func(map[string]any) {}, true},
		{"subject only", func(c map[string]any) { delete(c, "sid") }, true},
		{"session only", func(c map[string]any) { delete(c, "sub") }, true},
		{"foreign issuer", func(c map[string]any) { c["iss"] = "https://foreign.example" }, false},
		{"foreign audience", func(c map[string]any) { c["aud"] = "other-client" }, false},
		{"missing event", func(c map[string]any) { delete(c, "events") }, false},
		{"null event", func(c map[string]any) {
			c["events"] = map[string]any{"http://schemas.openid.net/event/backchannel-logout": nil}
		}, false},
		{"nonce even null", func(c map[string]any) { c["nonce"] = nil }, false},
		{"missing identity", func(c map[string]any) { delete(c, "sub"); delete(c, "sid") }, false},
		{"missing jti", func(c map[string]any) { delete(c, "jti") }, false},
		{"missing iat", func(c map[string]any) { delete(c, "iat") }, false},
		{"stale", func(c map[string]any) { c["iat"] = now.Add(-6 * time.Minute).Unix() }, false},
		{"future", func(c map[string]any) { c["iat"] = now.Add(time.Minute).Unix() }, false},
		{"expired", func(c map[string]any) { c["exp"] = now.Add(-time.Minute).Unix() }, false},
		{"unbounded lifetime", func(c map[string]any) { c["exp"] = now.Add(time.Hour).Unix() }, false},
		{"oversized jti", func(c map[string]any) { c["jti"] = strings.Repeat("x", 256) }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claims := maps.Clone(base)
			tc.change(claims)
			_, err := provider.VerifyLogout(t.Context(), signedLogout(t, issuer, claims))
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v err=%v", tc.valid, err)
			}
		})
	}
	raw := signedLogout(t, issuer, base)
	parts := strings.Split(raw, ".")
	parts[1] = base64.RawURLEncoding.EncodeToString([]byte(`{"iss":"forged"}`))
	if _, err := provider.VerifyLogout(t.Context(), strings.Join(parts, ".")); err == nil {
		t.Fatal("forged signature accepted")
	}
	if _, err := provider.VerifyLogout(t.Context(), strings.Repeat("x", 33<<10)); err == nil {
		t.Fatal("oversized token accepted")
	}
}
