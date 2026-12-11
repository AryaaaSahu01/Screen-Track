package webapp

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func publicFixture(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range map[string]string{"index.html": "<!doctype html><title>Screen-Track</title>", "assets/app.js": "export {}", "assets/app.css": "body{}", "recorder-assets/core/ffmpeg-core.wasm": "\x00asm\x01\x00\x00\x00", "licenses/FFmpeg.txt": "license notice", "assets/.env": "secret", "assets/source.ts": "private source"} {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
func TestPublicBoundary(t *testing.T) {
	dir := publicFixture(t)
	h, err := Open(dir, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'none'")
		w.WriteHeader(418)
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	for _, tc := range []struct {
		method, path string
		status       int
		contains     string
	}{
		{"GET", "/", 200, "Screen-Track"}, {"GET", "/recordings?workspace=abc", 200, "Screen-Track"}, {"GET", "/people", 200, "Screen-Track"}, {"GET", "/settings", 200, "Screen-Track"}, {"GET", "/join", 200, "Screen-Track"},
		{"GET", "/assets/app.js", 200, "export"}, {"GET", "/licenses/FFmpeg.txt", 200, "license notice"}, {"GET", "/assets/missing.js", 404, ""}, {"GET", "/unknown", 404, ""}, {"GET", "/assets/", 404, ""}, {"GET", "/assets/.env", 404, ""}, {"GET", "/assets/source.ts", 404, ""}, {"GET", "/assets/../index.html", 404, ""}, {"GET", "/assets/%2e%2e/index.html", 404, ""}, {"GET", "/assets/a%5cb.js", 404, ""}, {"GET", "/__fixture/session", 404, ""}, {"GET", "/@vite/client", 404, ""}, {"POST", "/recordings", 405, ""},
		{"GET", "/api/v1/missing", 418, ""}, {"GET", "/api", 418, ""}, {"GET", "/health", 418, ""}, {"GET", "/ready", 418, ""},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
			if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.contains) {
				t.Fatalf("status=%d body=%q", w.Code, w.Body.String())
			}
			if tc.status == 418 && w.Header().Get("Content-Security-Policy") != "default-src 'none'" {
				t.Fatal("API policy changed")
			}
		})
	}
	for _, tc := range []struct{ path, mime string }{{"/", "text/html"}, {"/assets/app.js", "text/javascript"}, {"/assets/app.css", "text/css"}, {"/recorder-assets/core/ffmpeg-core.wasm", "application/wasm"}} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("HEAD", tc.path, nil))
		if w.Code != 200 || w.Body.Len() != 0 || !strings.HasPrefix(w.Header().Get("Content-Type"), tc.mime) || w.Header().Get("Content-Length") == "" {
			t.Fatal("HEAD/MIME/length failed", tc.path, w.Result())
		}
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), "wasm-unsafe-eval") || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("missing public policy")
		}
	}
	outside := filepath.Join(t.TempDir(), "private.js")
	os.WriteFile(outside, []byte("secret"), 0600)
	if err := os.Symlink(outside, filepath.Join(dir, "assets", "escape.js")); err == nil {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/assets/escape.js", nil))
		if w.Code != 404 || strings.Contains(w.Body.String(), "secret") {
			t.Fatal("symlink escaped")
		}
	}
}
func TestIncompleteBuildRejected(t *testing.T) {
	if h, err := Open(t.TempDir(), http.NotFoundHandler()); err == nil {
		h.Close()
		t.Fatal("empty/source root accepted")
	}
}
