//go:build recorder_browser

package httpapi

import (
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func previewEmail(value string) (string, error) {
	value = strings.TrimSpace(value)
	address, err := mail.ParseAddress(value)
	if err != nil || len(value) > 254 || address.Address != value || strings.ContainsAny(value, "\r\n") {
		return "", fmt.Errorf("enter an email address")
	}
	return strings.ToLower(value), nil
}

// Temporary interactive fixture access. This is test source behind both an
// opt-in build tag and RECORDER_BROWSER_PREVIEW. It is never production auth.
func registerRecorderPreview(t *testing.T, mux *http.ServeMux, f *encryptionFixture, mutex *sync.Mutex) {
	actors := make(map[string]signedIn)
	mux.HandleFunc("GET /api/__preview", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
		fmt.Fprint(w, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Screen-Track — local preview</title><style>:root{color-scheme:light dark;font-family:'Segoe UI',system-ui,sans-serif}body{margin:0;min-height:100vh;display:grid;place-items:center;background:light-dark(#f5f6f8,#171a20);color:light-dark(#20242b,#ecedf0)}main{width:min(360px,calc(100vw - 64px));padding:28px;border:1px solid light-dark(#d9dde4,#3b414c);border-radius:6px;background:light-dark(#fff,#20242b)}h1{font-size:22px;margin:0 0 12px}p{font-size:14px;line-height:1.5}label{display:block;font-size:14px;margin-top:24px}input,button{font:inherit;box-sizing:border-box;width:100%;border-radius:4px;padding:10px 12px;margin-top:8px;border:1px solid #788291}button{background:#245cba;color:white;border-color:#245cba;cursor:pointer;margin-top:18px}:focus-visible{outline:3px solid #78aaff;outline-offset:3px}small{display:block;margin-top:20px;line-height:1.5}</style><main><h1>Screen-Track</h1><p>Temporary local frontend preview</p><p>Enter an email to create or reopen a test identity. No password or email is sent.</p><form method="post" action="/api/__preview"><label for="email">Preview email</label><input id="email" name="email" type="email" autocomplete="off" maxlength="254" required autofocus><button type="submit">Enter preview</button></form><small>Test accounts only. This is not real signup, email verification or MFA. Sessions and server files are temporary. Do not enter a password or use sensitive recordings.</small></main></html>`)
	})
	mux.HandleFunc("GET /api/v1/auth/login", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/api/__preview", http.StatusSeeOther)
	})
	mux.HandleFunc("POST /api/__preview", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != testOrigin {
			http.Error(w, "Use the local preview page", 403)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "Invalid form", 400)
			return
		}
		email, err := previewEmail(r.PostForm.Get("email"))
		if err != nil {
			http.Error(w, "Enter a valid preview email", 400)
			return
		}
		mutex.Lock()
		defer mutex.Unlock()
		actor, exists := actors[email]
		if !exists {
			if len(actors) >= 20 {
				http.Error(w, "Preview account limit reached", 429)
				return
			}
			subject := "Preview · " + email
			actor = makeBrowser(t, f.api.URL).login(t, f.issuer, subject, email)
		} else {
			actor = actor.testBrowser.login(t, f.issuer, actor.subject, email)
		}
		// Controlled test-issuer elevation, explicitly not real provider/MFA proof.
		actor.elevate(t, f.issuer)
		actors[email] = actor
		f.actors[actor.id] = actor
		target, _ := url.Parse(actor.base)
		for _, cookie := range actor.client.Jar.Cookies(target) {
			if cookie.Name == "screen_track_session" {
				http.SetCookie(w, &http.Cookie{Name: cookie.Name, Value: cookie.Value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, "/", http.StatusSeeOther)
	})
}
