package config

import (
	"fmt"
	"os"
	"strings"
)

func loadAuthMethods(cfg *Config) error {
	for _, entry := range []struct {
		name   string
		target *bool
	}{{"EMAIL_SIGNUP_ENABLED", &cfg.EmailSignupEnabled}, {"GOOGLE_AUTH_ENABLED", &cfg.GoogleAuthEnabled}} {
		value := strings.TrimSpace(os.Getenv(entry.name))
		switch value {
		case "", "false":
			*entry.target = false
		case "true":
			*entry.target = true
		default:
			return fmt.Errorf("%s must be true or false", entry.name)
		}
	}
	cfg.GoogleBrokerAlias = env("OIDC_GOOGLE_BROKER_ALIAS", "google")
	if len(cfg.GoogleBrokerAlias) > 64 || strings.ContainsFunc(cfg.GoogleBrokerAlias, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) {
		return fmt.Errorf("OIDC_GOOGLE_BROKER_ALIAS must be a bounded broker alias")
	}
	return nil
}
