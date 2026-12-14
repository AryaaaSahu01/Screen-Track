package identity

import (
	"golang.org/x/oauth2"
	"net/url"
	"testing"
)

func TestAuthorizationMethodsKeepOIDCBoundary(t *testing.T) {
	p := &Provider{oauth: oauth2.Config{ClientID: "app", RedirectURL: "http://localhost:5173/api/v1/auth/callback", Endpoint: oauth2.Endpoint{AuthURL: "https://issuer.example/authorize"}, Scopes: []string{"openid", "email", "profile"}}, googleBrokerAlias: "configured-google", stepUpACR: "2"}
	for _, method := range []FlowMethod{SignIn, Registration, Google} {
		u, err := url.Parse(p.AuthorizationURL("state", "verifier", "nonce", false, method))
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		if u.Host != "issuer.example" || q.Get("state") != "state" || q.Get("nonce") != "nonce" || q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" || q.Get("redirect_uri") != "http://localhost:5173/api/v1/auth/callback" {
			t.Fatal("OIDC protections changed")
		}
		if method == Registration && q.Get("prompt") != "create" {
			t.Fatal("registration must use provider registration")
		}
		if method == Google && q.Get("kc_idp_hint") != "configured-google" {
			t.Fatal("Google must use the fixed configured Keycloak broker")
		}
		if q.Get("acr_values") != "" || q.Get("max_age") != "" {
			t.Fatal("ordinary signup/login must not request elevated session")
		}
	}
	u, _ := url.Parse(p.AuthorizationURL("state", "verifier", "nonce", true, Google))
	if u.Query().Get("prompt") != "login" || u.Query().Get("acr_values") != "2" || u.Query().Get("kc_idp_hint") != "" {
		t.Fatal("step-up must retain its fresh provider flow")
	}
}
