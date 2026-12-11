package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestLocalProxyBoundary(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "http://localhost:8080" || r.URL.Path != "/api/v1/me" {
			t.Error("request context changed")
		}
		w.Header().Set("Content-Security-Policy", "default-src 'none'")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(401)
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	h := applicationProxy(target)
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "http://localhost:8080/api/v1/me", nil)
	r.Header.Set("Origin", "http://localhost:8080")
	h.ServeHTTP(w, r)
	if w.Code != 401 || w.Header().Get("Content-Security-Policy") != "default-src 'none'" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("proxy changed API policy")
	}
}
func TestRuntimeEnvironmentSeparation(t *testing.T) {
	env := apiEnvironment([]string{"MIGRATION_DATABASE_URL=private", "SCREEN_TRACK_OWNER_PASSWORD=private", "INTEGRATION_OWNER_DATABASE_URL=private", "DATABASE_URL=app", "HTTP_ADDR=127.0.0.1:8081"})
	joined := strings.Join(env, ";")
	if strings.Contains(joined, "private") || !strings.Contains(joined, "DATABASE_URL=app") {
		t.Fatal("schema credential reached API")
	}
}
