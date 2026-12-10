//go:build recorder_browser

package httpapi

import "testing"

func TestPreviewEmailBoundary(t *testing.T) {
	for _, value := range []string{"", "bad", "Name <person@example.test>", "person@example.test\nX: y"} {
		if _, err := previewEmail(value); err == nil {
			t.Fatalf("invalid preview address accepted")
		}
	}
	if value, err := previewEmail(" Person@Example.test "); err != nil || value != "person@example.test" {
		t.Fatal("normalized preview address rejected")
	}
}
