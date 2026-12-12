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

// err is published before done closes. Every waiter can observe completion;
// none can consume another waiter's notification.
type supervisedChild struct {
	command *exec.Cmd
	done    chan struct{}
	err     error
}

func startChild(command *exec.Cmd, onExit context.CancelFunc) (*supervisedChild, error) {
	if err := command.Start(); err != nil {
		return nil, err
	}
	child := &supervisedChild{command: command, done: make(chan struct{})}
	go func() {
		child.err = command.Wait()
		close(child.done)
		onExit()
	}()
	return child, nil
}
func (child *supervisedChild) failure() error {
	<-child.done
	if child.err == nil {
		return errors.New("local API stopped")
	}
	return child.err
}
func (child *supervisedChild) terminate(grace time.Duration) {
	select {
	case <-child.done:
		return
	default:
	}
	_ = child.command.Process.Signal(syscall.SIGTERM)
	timer := time.NewTimer(grace)
	defer timer.Stop()
	select {
	case <-child.done:
		return
	case <-timer.C:
		_ = child.command.Process.Kill()
		select {
		case <-child.done:
		case <-time.After(time.Second):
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
	command := exec.Command("/app/api")
	command.Env = apiEnvironment(os.Environ())
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	child, err := startChild(command, cancel)
	if err != nil {
		return errors.New("local API could not start")
	}
	defer child.terminate(25 * time.Second)
	if err = waitHTTP(startup, "http://127.0.0.1:8081/health"); err != nil {
		select {
		case <-child.done:
			return child.failure()
		default:
			return err
		}
	}
	cancel()
	target, _ := url.Parse("http://127.0.0.1:8081")
	server := &http.Server{Addr: "0.0.0.0:8080", Handler: applicationProxy(target), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 75 * time.Second, WriteTimeout: 6 * time.Minute, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10, ErrorLog: log.New(io.Discard, "", 0)}
	serving := make(chan error, 1)
	go func() { serving <- server.ListenAndServe() }()
	select {
	case <-child.done:
		return child.failure()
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
