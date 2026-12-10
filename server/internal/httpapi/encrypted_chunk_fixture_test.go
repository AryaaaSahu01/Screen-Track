package httpapi

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Deterministic reproduction of a worker holding the upload lock for one try.
func TestEncryptedChunkFixtureRetryIdentity(t *testing.T) {
	data := bytes.Repeat([]byte{17}, 512)
	calls := 0
	var id, hash string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 1025))
		if err != nil || !bytes.Equal(body, data) {
			t.Error("changed chunk bytes")
		}
		calls++
		if calls == 1 {
			id = r.Header.Get("X-Upload-Request-ID")
			hash = r.Header.Get("X-Chunk-SHA256")
			w.Header().Set("Retry-After", "1")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(409)
			io.WriteString(w, `{"code":"upload_busy"}`)
			return
		}
		if id == "" || id != r.Header.Get("X-Upload-Request-ID") || hash != r.Header.Get("X-Chunk-SHA256") {
			t.Error("retry changed immutable chunk identity")
		}
		w.WriteHeader(204)
	}))
	defer server.Close()
	uploadEncryptedBytes(t, signedIn{testBrowser: makeBrowser(t, server.URL)}, "/controlled-upload", data)
	if calls != 2 {
		t.Fatalf("expected bounded transient retry, got %d calls", calls)
	}
}
