package httpapi

import (
	"net/http/httptest"
	"sync"
	"time"
)

// Controlled response backpressure only. The real handler/auth/DB/file descriptor
// execute unchanged; regular network delivery is exercised by the existing suite.
type mediaDownloadGate struct {
	*httptest.ResponseRecorder
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func newMediaDownloadGate() *mediaDownloadGate {
	return &mediaDownloadGate{ResponseRecorder: httptest.NewRecorder(), entered: make(chan struct{}), release: make(chan struct{})}
}
func (g *mediaDownloadGate) SetReadDeadline(time.Time) error  { return nil }
func (g *mediaDownloadGate) SetWriteDeadline(time.Time) error { return nil }
func (g *mediaDownloadGate) Write(data []byte) (int, error) {
	g.once.Do(func() { close(g.entered) })
	<-g.release
	return g.ResponseRecorder.Write(data)
}
