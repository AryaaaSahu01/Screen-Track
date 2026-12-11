// local-runtime is the single-host development container supervisor. It keeps
// the development API on loopback, sharing localhost with the real Keycloak
// container, and publishes only through Docker's explicit host-loopback ports.
package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func apiEnvironment(source []string) []string {
	var result []string
	for _, entry := range source {
		name, _, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(name, "INTEGRATION_") || strings.Contains(name, "OWNER_PASSWORD") || name == "MIGRATION_DATABASE_URL" || name == "POSTGRES_PASSWORD" || strings.HasPrefix(name, "KC_BOOTSTRAP_") {
			continue
		}
		result = append(result, entry)
	}
	return result
}
func applicationProxy(target *url.URL) http.Handler {
	proxy := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(target); r.Out.Host = r.In.Host }, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
		w.Header().Set("Cache-Control", "no-store")
		http.Error(w, "The local API is unavailable.", 503)
	}, ErrorLog: log.New(io.Discard, "", 0)}
	return proxy
}
func waitHTTP(ctx context.Context, address string) error {
	client := &http.Client{Timeout: 3 * time.Second}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		r, err := http.NewRequestWithContext(ctx, "GET", address, nil)
		if err != nil {
			return errors.New("invalid local readiness address")
		}
		res, err := client.Do(r)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return errors.New("local prerequisite readiness timed out")
		case <-ticker.C:
		}
	}
}
func run() error {
	if os.Getenv("APP_ENV") != "development" || os.Getenv("HTTP_ADDR") != "127.0.0.1:8081" {
		return errors.New("local-runtime requires the development loopback API configuration")
	}
	issuer, err := url.Parse(os.Getenv("OIDC_ISSUER"))
	if err != nil || issuer.Scheme != "http" || issuer.Host != "localhost:8280" || issuer.RawQuery != "" || issuer.User != nil {
		return errors.New("local-runtime requires its separate localhost pilot issuer")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	startup, cancel := context.WithTimeout(ctx, 150*time.Second)
	defer cancel()
	if err = waitHTTP(startup, issuer.String()+"/.well-known/openid-configuration"); err != nil {
		return err
	}
	child := exec.Command("/app/api")
	child.Env = apiEnvironment(os.Environ())
	child.Stdout = os.Stdout
	child.Stderr = os.Stderr
	if err = child.Start(); err != nil {
		return errors.New("local API could not start")
	}
	done := make(chan error, 1)
	go func() { done <- child.Wait() }()
	defer func() {
		_ = child.Process.Signal(syscall.SIGTERM)
		select {
		case <-done:
		case <-time.After(25 * time.Second):
			_ = child.Process.Kill()
		}
	}()
	if err = waitHTTP(startup, "http://127.0.0.1:8081/health"); err != nil {
		return err
	}
	cancel()
	target, _ := url.Parse("http://127.0.0.1:8081")
	server := &http.Server{Addr: "0.0.0.0:8080", Handler: applicationProxy(target), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 75 * time.Second, WriteTimeout: 6 * time.Minute, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10, ErrorLog: log.New(io.Discard, "", 0)}
	serving := make(chan error, 1)
	go func() { serving <- server.ListenAndServe() }()
	select {
	case err = <-done:
		if err == nil {
			err = errors.New("local API stopped")
		}
		return err
	case err = <-serving:
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 22*time.Second)
	defer cancel()
	return server.Shutdown(shutdown)
}
func main() {
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}
