package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"syscall"
	"testing"
	"time"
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

// This subprocess is the actual supervised process, never an API auth fixture.
func TestChildProcessHelper(t *testing.T) {
	switch os.Getenv("SCREEN_TRACK_CHILD_TEST") {
	case "exit":
		os.Exit(23)
	case "input":
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(23)
	case "ignore":
		signal.Ignore(syscall.SIGTERM)
		fmt.Println("ready")
		time.Sleep(time.Minute)
	}
}
func childCommand(mode string) *exec.Cmd {
	cmd := exec.Command(os.Args[0], "-test.run=^TestChildProcessHelper$")
	cmd.Env = append(os.Environ(), "SCREEN_TRACK_CHILD_TEST="+mode, "GORACE=atexit_sleep_ms=0")
	return cmd
}
func TestExitedChildCleanupBroadcastsAndRetainsError(t *testing.T) {
	child, err := startChild(childCommand("exit"), func() {})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-child.done:
	case <-time.After(5 * time.Second):
		t.Fatal("child did not exit")
	}
	// Observing completion in the main waiter must not consume cleanup's signal.
	for i := 0; i < 3; i++ {
		started := time.Now()
		child.terminate(2 * time.Second)
		if time.Since(started) > 500*time.Millisecond {
			t.Fatal("cleanup waited for an already exited child")
		}
		var exit *exec.ExitError
		if !errors.As(child.err, &exit) || exit.ExitCode() != 23 {
			t.Fatalf("lost child exit: %v", child.err)
		}
	}
}
func TestChildExitCancelsInFlightReadiness(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	entered := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { close(entered); <-r.Context().Done() }))
	defer upstream.Close()
	cmd := childCommand("input")
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	child, err := startChild(cmd, cancel)
	if err != nil {
		t.Fatal(err)
	}
	defer child.terminate(100 * time.Millisecond)
	result := make(chan error, 1)
	go func() { result <- waitHTTP(ctx, upstream.URL) }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("readiness never requested")
	}
	_ = input.Close()
	select {
	case err = <-result:
		if err == nil {
			t.Fatal("exited child reported ready")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("readiness did not cancel on child exit")
	}
	<-child.done
	var exit *exec.ExitError
	if !errors.As(child.err, &exit) || exit.ExitCode() != 23 {
		t.Fatalf("readiness lost child error: %v", child.err)
	}
}
func TestRunningChildTerminationIsBounded(t *testing.T) {
	cmd := childCommand("ignore")
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	child, err := startChild(cmd, func() {})
	if err != nil {
		t.Fatal(err)
	}
	defer child.terminate(100 * time.Millisecond)
	ready := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(output).ReadString('\n'); ready <- line }()
	select {
	case line := <-ready:
		if line != "ready\n" {
			t.Fatal("child did not enter signal-ignore mode")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("child did not start")
	}
	started := time.Now()
	child.terminate(100 * time.Millisecond)
	if time.Since(started) > 2*time.Second {
		t.Fatal("running child cleanup exceeded bound")
	}
	select {
	case <-child.done:
	case <-time.After(time.Second):
		t.Fatal("killed child was not reaped")
	}
}
