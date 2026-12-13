package httpapi

import (
	"errors"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"mime"
	"net/http"
	"strconv"
	"strings"
)

// Recovery is presentation-only. JSON/API errors, status and session semantics remain.
func signInRecoveryDocument(r *http.Request, err error) bool {
	if !errors.Is(err, identity.ErrVerification) || r.Header.Get("Sec-Fetch-Mode") != "navigate" || r.Header.Get("Sec-Fetch-Dest") != "document" {
		return false
	}
	for _, item := range strings.Split(r.Header.Get("Accept"), ",") {
		media, params, parseErr := mime.ParseMediaType(strings.TrimSpace(item))
		if parseErr != nil || media != "text/html" {
			continue
		}
		if raw, ok := params["q"]; ok {
			q, e := strconv.ParseFloat(raw, 64)
			if e != nil || !(q > 0 && q <= 1) {
				continue
			}
		}
		return true
	}
	return false
}
