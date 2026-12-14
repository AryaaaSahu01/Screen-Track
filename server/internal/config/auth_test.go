package config

import "testing"

func TestAuthMethodConfiguration(t *testing.T) {
	for _, tc := range []struct {
		email, google, alias           string
		wantEmail, wantGoogle, invalid bool
	}{
		{"", "", "", false, false, false}, {"true", "false", "", true, false, false}, {"false", "true", "google", false, true, false}, {"true", "true", "google-work", true, true, false},
		{"1", "false", "", false, false, true}, {"false", "yes", "google", false, false, true}, {"false", "true", "https://evil.example", false, false, true},
	} {
		t.Run(tc.email+"/"+tc.google+"/"+tc.alias, func(t *testing.T) {
			t.Setenv("EMAIL_SIGNUP_ENABLED", tc.email)
			t.Setenv("GOOGLE_AUTH_ENABLED", tc.google)
			t.Setenv("OIDC_GOOGLE_BROKER_ALIAS", tc.alias)
			var cfg Config
			err := loadAuthMethods(&cfg)
			if (err != nil) != tc.invalid {
				t.Fatalf("validation err=%v", err)
			}
			if err == nil && (cfg.EmailSignupEnabled != tc.wantEmail || cfg.GoogleAuthEnabled != tc.wantGoogle) {
				t.Fatal("independent default-false gates not respected")
			}
		})
	}
}
