package httpapi

import (
	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"net/http"
)

func recordingSummary(r *http.Request, q *db.Queries, _ db.BindSessionRow) (response, error) {
	if r.URL.RawQuery != "" {
		return response{}, invalid("Recording summary does not accept filters or actor overrides.")
	}
	count, err := q.VisibleBusinessSessions(r.Context())
	if err != nil {
		return response{}, err
	}
	if count < 0 || count > 9007199254740991 {
		return response{}, fail(http.StatusServiceUnavailable, "temporarily_unavailable", "Recording summary is unavailable.")
	}
	return jsonResponse(http.StatusOK, struct {
		VisibleBusinessSessions int64 `json:"visible_business_sessions"`
	}{count}), nil
}
