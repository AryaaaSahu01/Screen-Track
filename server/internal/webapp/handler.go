// Package webapp serves only a completed public Vite build. API policy remains
// owned by httpapi; private storage and source trees are never static routes.
package webapp

import (
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
)

const Policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"

type Handler struct {
	root *os.Root
	api  http.Handler
}

func Open(directory string, api http.Handler) (*Handler, error) {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, errors.New("built frontend root is unavailable")
	}
	h := &Handler{root: root, api: api}
	for _, name := range []string{"index.html", "recorder-assets/core/ffmpeg-core.wasm"} {
		f, e := root.Open(name)
		if e != nil {
			root.Close()
			return nil, errors.New("frontend requires a complete public build")
		}
		st, e := f.Stat()
		f.Close()
		if e != nil || !st.Mode().IsRegular() || st.Size() == 0 {
			root.Close()
			return nil, errors.New("frontend build is incomplete")
		}
	}
	return h, nil
}
func (h *Handler) Close() error { return h.root.Close() }
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if p == "/api" || strings.HasPrefix(p, "/api/") || p == "/health" || p == "/ready" {
		h.api.ServeHTTP(w, r)
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(405)
		return
	}
	name := ""
	switch p {
	case "/", "/recordings", "/people", "/settings", "/join", "/signup":
		name = "index.html"
	default:
		candidate := strings.TrimPrefix(p, "/")
		if !fs.ValidPath(candidate) || strings.ContainsAny(candidate, "\\:\x00") {
			http.NotFound(w, r)
			return
		}
		for _, part := range strings.Split(candidate, "/") {
			if strings.HasPrefix(part, ".") {
				http.NotFound(w, r)
				return
			}
		}
		ext := path.Ext(candidate)
		allowed := (strings.HasPrefix(candidate, "assets/") || strings.HasPrefix(candidate, "recorder-assets/")) && (ext == ".js" || ext == ".css" || ext == ".wasm" || ext == ".svg" || ext == ".png" || ext == ".woff2" || ext == ".txt")
		if strings.HasPrefix(candidate, "licenses/") && ext == ".txt" {
			allowed = true
		}
		if candidate == "favicon.svg" || candidate == "account-theme.js" {
			allowed = true
		}
		if !allowed {
			http.NotFound(w, r)
			return
		}
		name = candidate
	}
	f, err := h.root.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Security-Policy", Policy)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	if mime := map[string]string{".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}[path.Ext(name)]; mime != "" {
		w.Header().Set("Content-Type", mime)
	}
	http.ServeContent(w, r, name, st.ModTime(), f)
}
