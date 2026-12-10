//go:build recorder_browser

package httpapi

// This bridge is compiled only by the opt-in browser test build tag, never by
// production builds. It uses the existing signed test issuer and real roles.
import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
)

func TestRecorderBrowserBridge(t *testing.T) {
	if os.Getenv("RECORDER_BROWSER_BRIDGE") != "1" {
		t.Fatal("explicit isolated browser bridge opt-in required")
	}
	var targetDatabase string
	for _, role := range []struct{ env, user string }{{"OWNER", "screen_track_owner"}, {"APP", "screen_track_app"}, {"WORKER", "screen_track_media_worker"}} {
		c, err := pgx.ParseConfig(os.Getenv("INTEGRATION_" + role.env + "_DATABASE_URL"))
		if err != nil || c.User != role.user || !strings.HasSuffix(c.Database, "_test") || targetDatabase != "" && targetDatabase != c.Host+":"+strconv.Itoa(int(c.Port))+"/"+c.Database {
			t.Fatal("explicit same isolated _test database and distinct owner/app/worker connections required")
		}
		targetDatabase = c.Host + ":" + strconv.Itoa(int(c.Port)) + "/" + c.Database
	}
	seconds, err := strconv.Atoi(os.Getenv("RECORDER_BROWSER_TIMEOUT"))
	if err != nil || seconds < 1 || seconds > 3600 {
		t.Fatal("RECORDER_BROWSER_TIMEOUT must be bounded to 1..3600 seconds")
	}
	address := os.Getenv("RECORDER_BROWSER_LISTEN")
	if address == "" {
		address = "127.0.0.1:4319"
	}
	f := newEncryptionFixture(t)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	worker, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := worker.Stop(ctx); err != nil {
			t.Error("browser worker shutdown failed")
		}
	}()
	cfg := f.cfg
	cfg.MaxSessionActiveMS = 1800000
	cfg.CaptureLeaseTTL = 8 * time.Second
	data, err := store.Open(t.Context(), os.Getenv("INTEGRATION_APP_DATABASE_URL"), 12)
	if err != nil {
		t.Fatal("browser runtime role connection failed")
	}
	defer data.Pool.Close()
	provider, err := identity.Open(t.Context(), cfg)
	if err != nil {
		t.Fatal("browser signed test issuer initialization failed")
	}
	api := httptest.NewServer(New(cfg, data, provider, logger, f.uploads))
	defer api.Close()
	upstream, _ := url.Parse(api.URL)
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	director := proxy.Director
	// The loopback proxy adapts the controlled app origin to the fixture origin.
	// The production API still performs its normal Origin/security checks.
	proxy.Director = func(r *http.Request) {
		director(r)
		if r.Header.Get("Origin") != "" {
			r.Header.Set("Origin", testOrigin)
		}
	}
	var mutex sync.Mutex
	refresh := func() {
		for id, actor := range f.actors {
			actor = actor.testBrowser.login(t, f.issuer, actor.subject, actor.email)
			actor.elevate(t, f.issuer)
			f.actors[id] = actor
		}
	}
	done := make(chan struct{}, 1)
	mux := http.NewServeMux()
	if os.Getenv("RECORDER_BROWSER_PREVIEW") == "1" {
		registerRecorderPreview(t, mux, f, &mutex)
	}
	mux.HandleFunc("GET /__fixture/ready", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	mux.HandleFunc("GET /__fixture/session", func(w http.ResponseWriter, r *http.Request) {
		mutex.Lock()
		defer mutex.Unlock()
		// Each scenario gets its own actor: a prior logout may leave a valid lease.
		actor := f.login(t, "browser-recorder")
		actor.elevate(t, f.issuer)
		actor.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Real API browser fixture", "time_zone": "UTC"}).expect(t, 201)
		target, _ := url.Parse(actor.base)
		for _, cookie := range actor.client.Jar.Cookies(target) {
			if cookie.Name == "screen_track_session" {
				http.SetCookie(w, &http.Cookie{Name: cookie.Name, Value: cookie.Value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(204)
	})
	mux.HandleFunc("POST /__fixture/done", func(w http.ResponseWriter, r *http.Request) {
		mutex.Lock()
		defer mutex.Unlock()
		refresh()
		w.WriteHeader(204)
		select {
		case done <- struct{}{}:
		default:
		}
	})
	mux.Handle("/", proxy)
	listener, err := net.Listen("tcp", address)
	if err != nil {
		t.Fatal("browser bridge port unavailable")
	}
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 90 * time.Second, WriteTimeout: 90 * time.Second, IdleTimeout: 15 * time.Second}
	serving := make(chan error, 1)
	go func() { serving <- server.Serve(listener) }()
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if server.Shutdown(ctx) != nil {
			server.Close()
		}
	}()
	t.Log("Isolated real API/River browser bridge ready; controlled signed issuer and synthetic display source")
	select {
	case <-done:
	case <-time.After(time.Duration(seconds) * time.Second):
		t.Error("browser bridge deadline reached")
	case err := <-serving:
		if err != http.ErrServerClosed {
			t.Error("browser bridge serving failed")
		}
	}
}
