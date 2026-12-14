package identity

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode"
)

// Logout contains only issuer-authenticated routing claims. Never log the raw JWT.
type Logout struct {
	Issuer    string
	Subject   string
	SessionID string
	TokenID   string
	IssuedAt  time.Time
	ExpiresAt time.Time
}

func boundedPrincipal(value string, required bool) bool {
	return (!required || value != "") && len(value) <= 255 && !strings.ContainsFunc(value, unicode.IsControl)
}
func (p *Provider) VerifyLogout(ctx context.Context, raw string) (Logout, error) {
	if len(raw) == 0 || len(raw) > 32<<10 {
		return Logout{}, ErrVerification
	}
	token, err := p.verifier.VerifyLogout(ctx, raw)
	if err != nil {
		return Logout{}, ErrVerification
	}
	now := time.Now()
	if token.Issuer != p.issuer || token.IssuedAt.IsZero() || token.IssuedAt.Before(now.Add(-5*time.Minute)) || token.IssuedAt.After(now.Add(30*time.Second)) || !token.Expiry.After(now) || !token.Expiry.After(token.IssuedAt) || token.Expiry.After(token.IssuedAt.Add(10*time.Minute)) || !boundedPrincipal(token.TokenID, true) || !boundedPrincipal(token.Subject, false) || !boundedPrincipal(token.SessionID, false) {
		return Logout{}, ErrVerification
	}
	var claims struct {
		Events map[string]json.RawMessage `json:"events"`
	}
	if token.Claims(&claims) != nil {
		return Logout{}, ErrVerification
	}
	var event map[string]json.RawMessage
	if json.Unmarshal(claims.Events["http://schemas.openid.net/event/backchannel-logout"], &event) != nil || event == nil {
		return Logout{}, ErrVerification
	}
	return Logout{Issuer: token.Issuer, Subject: token.Subject, SessionID: token.SessionID, TokenID: token.TokenID, IssuedAt: token.IssuedAt, ExpiresAt: token.Expiry}, nil
}
