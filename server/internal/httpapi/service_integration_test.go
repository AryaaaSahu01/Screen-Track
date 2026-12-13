package httpapi

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/db/migrations"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
)

func TestBusinessAPI(t *testing.T) {
	ownerDSN, appDSN := os.Getenv("INTEGRATION_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_APP_DATABASE_URL")
	if ownerDSN == "" && appDSN == "" {
		t.Skip("set both integration DSNs to exercise PostgreSQL and signed OIDC through HTTP")
	}
	if ownerDSN == "" || appDSN == "" {
		t.Fatal("both integration database URLs must be configured")
	}
	ownerCfg, err := pgx.ParseConfig(ownerDSN)
	if err != nil || !strings.HasSuffix(ownerCfg.Database, "_test") {
		t.Fatal("use an isolated PostgreSQL database ending in _test")
	}
	appCfg, err := pgx.ParseConfig(appDSN)
	if err != nil || appCfg.Database != ownerCfg.Database || appCfg.Host != ownerCfg.Host || appCfg.Port != ownerCfg.Port {
		t.Fatal("both integration roles must connect to the same isolated database")
	}
	admin, err := pgx.Connect(t.Context(), ownerDSN)
	if err != nil {
		t.Fatal("database migration role could not connect")
	}
	t.Cleanup(func() { _ = admin.Close(t.Context()) })
	for range 2 {
		if err := migrations.Run(t.Context(), admin); err != nil {
			t.Fatal(err)
		}
	}
	data, err := store.Open(t.Context(), appDSN, 8)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(data.Pool.Close)
	p := newTestIssuer(t)
	var admitted int32
	if err := admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.accounts").Scan(&admitted); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{
		Origin: testOrigin, OIDCIssuer: p.server.URL, OIDCClientID: testClientID,
		OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR,
		AdmissionLimit: admitted + 20, BusinessLimit: 5, MemberLimit: 10,
		MonthlyActiveLimitMS: 60_000, MaxSessionActiveMS: 40_000, MaxOpenReservations: 3,
		SessionTTL: time.Hour, CaptureLeaseTTL: 2 * time.Minute, ReservationTTL: time.Hour,
	}
	provider, err := identity.Open(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	api := httptest.NewServer(New(cfg, data, provider, logger))
	t.Cleanup(api.Close)
	b := makeBrowser(t, api.URL)
	b.hit(t, "GET", "/health", nil).expect(t, 200)
	head := b.hit(t, "HEAD", "/health", nil).expect(t, 200)
	if len(head.raw) != 0 {
		t.Fatal("HEAD health probe unexpectedly has a response body")
	}
	probe, err := b.request("POST", "/health", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	probe.expect(t, 405)
	if probe.header.Get("Allow") != "GET, HEAD" {
		t.Fatal("health probe advertised incorrect methods")
	}
	b.hit(t, "GET", "/missing", nil).expect(t, 404)
	b.hit(t, "GET", "/ready", nil).expect(t, 200)
	b.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	run := testUUID()
	reject := func(subject string, claims map[string]any) {
		t.Helper()
		start := b.hit(t, "GET", "/api/v1/auth/login", nil).expect(t, 303)
		callback := p.authorize(t, start.header.Get("Location"), subject, subject+"@example.test", claims)
		unbound := makeBrowser(t, api.URL)
		unbound.hit(t, "GET", callback, nil).expect(t, 401)
		b.hit(t, "GET", callback, nil).expect(t, 401)
		b.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	}
	reject("unverified-"+run, map[string]any{"email_verified": false})
	reject("bad-nonce-"+run, map[string]any{"nonce": testUUID()})
	reject("bad-audience-"+run, map[string]any{"aud": "another-client"})
	signIn := func(label string) signedIn {
		t.Helper()
		subject := label + "-" + run
		return makeBrowser(t, api.URL).login(t, p, subject, subject+"@example.test")
	}
	owner, member := signIn("owner"), signIn("member")
	reviewer, coordinator := signIn("reviewer"), signIn("coordinator")
	outsider := signIn("outsider")
	renamed := makeBrowser(t, api.URL).login(t, p, outsider.subject, "updated-"+run+"@example.test")
	if renamed.id != outsider.id {
		t.Fatal("a verified email update should preserve the account and its workspace")
	}
	workspaces := "/api/v1/workspaces"
	personal := owner.hit(t, "GET", workspaces, nil).expect(t, 200).object(t)["items"].([]any)
	if len(personal) != 1 || personal[0].(map[string]any)["kind"] != "personal" {
		t.Fatalf("first login should atomically create one personal workspace: %v", personal)
	}
	personalID := personal[0].(map[string]any)["id"].(string)
	owner.hit(t, "GET", workspaces+"/"+personalID+"/recordings", nil).expect(t, 404)
	previousSession := owner.session()
	old := makeBrowser(t, api.URL)
	apiURL, err := url.Parse(api.URL)
	if err != nil {
		t.Fatal(err)
	}
	old.client.Jar.SetCookies(apiURL, owner.client.Jar.Cookies(apiURL))
	badStep := owner.hit(t, "POST", "/api/v1/auth/step-up", nil).expect(t, 200).object(t)
	callback := p.authorize(t, badStep["authorization_url"].(string), owner.subject, owner.email, map[string]any{"acr": "password"})
	owner.hit(t, "GET", callback, nil).expect(t, 401)

	// Browser document failure is a fixed presentation redirect, never a session grant.
	// JSON callers above still receive401; the original actor/session survives failed MFA.
	doc, err := http.NewRequest("GET", api.URL+callback+"&return_to=https://untrusted.invalid/", nil)
	if err != nil {
		t.Fatal(err)
	}
	doc.Header.Set("Sec-Fetch-Mode", "navigate")
	doc.Header.Set("Sec-Fetch-Dest", "document")
	doc.Header.Set("Accept", "text/html")
	rejected, err := owner.client.Do(doc)
	if err != nil {
		t.Fatal(err)
	}
	rejected.Body.Close()
	if rejected.StatusCode != 303 || rejected.Header.Get("Location") != testOrigin+"/?account_error=interrupted" || len(rejected.Header.Values("Set-Cookie")) != 0 {
		t.Fatal("document recovery changed authentication or return authority")
	}
	if owner.session() != previousSession || owner.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)["id"] != owner.id {
		t.Fatal("failed MFA presentation replaced the actor")
	}

	owner.elevate(t, p)
	if owner.session() == previousSession {
		t.Fatal("step-up failed to rotate the session")
	}
	old.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	create := func(name string) string {
		t.Helper()
		body := map[string]any{"request_id": testUUID(), "name": name, "time_zone": "America/Santiago"}
		first := owner.hit(t, "POST", workspaces, body).expect(t, 201).object(t)
		second := owner.hit(t, "POST", workspaces, body).expect(t, 201).object(t)
		if first["id"] != second["id"] || first["role"] != "owner" {
			t.Fatalf("workspace creation was not idempotent: %v %v", first, second)
		}
		body["name"] = name + " changed"
		owner.hit(t, "POST", workspaces, body).expect(t, 409)
		return first["id"].(string)
	}
	wID, otherID := create("Studio"), create("Research")
	w, other := workspaces+"/"+wID, workspaces+"/"+otherID
	outsider.hit(t, "GET", w, nil).expect(t, 404)
	badOrigin, err := owner.request("POST", workspaces, "http://another-site.test", nil)
	if err != nil {
		t.Fatal(err)
	}
	badOrigin.expect(t, 403)
	owner.hit(t, "POST", w+"/leave", nil).expect(t, 409)
	invite := func(path string, who signedIn, role string) string {
		t.Helper()
		token := identity.NewToken()
		body := map[string]any{"email": who.email, "role": role, "token": token}
		first := owner.hit(t, "POST", path+"/invitations", body).expect(t, 201).object(t)
		second := owner.hit(t, "POST", path+"/invitations", body).expect(t, 201).object(t)
		if first["id"] != second["id"] || first["token"] != nil || first["token_hash"] != nil {
			t.Fatal("invitation retry changed its ID or exposed its token")
		}
		return token
	}
	accept := func(who signedIn, token string, status int) testReply {
		t.Helper()
		return who.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, status)
	}
	oldInvite := invite(w, member, "member")
	token := invite(w, member, "member")
	accept(member, oldInvite, 404)
	accept(outsider, token, 404)
	accept(member, token, 200)
	accept(member, token, 200)
	var acceptedEvents int
	if err := admin.QueryRow(t.Context(), `SELECT count(*) FROM screen_track.audit_events
		WHERE workspace_id = $1 AND actor_id = $2 AND action = 'invitation.accepted'`, wID, member.id).Scan(&acceptedEvents); err != nil {
		t.Fatal(err)
	}
	if acceptedEvents != 1 {
		t.Fatalf("invitation acceptance retries must emit one invitation.accepted audit event, got %d", acceptedEvents)
	}
	accept(reviewer, invite(w, reviewer, "reviewer"), 200)
	accept(coordinator, invite(w, coordinator, "coordinator"), 200)
	accept(member, invite(other, member, "member"), 200)
	coordinator.hit(t, "GET", w+"/members", nil).expect(t, 200)
	coordinator.hit(t, "POST", w+"/invitations", nil).expect(t, 403)
	coordinator.hit(t, "PUT", w+"/members/"+coordinator.id+"/role", map[string]any{"role": "reviewer"}).expect(t, 403)
	coordinator.hit(t, "DELETE", w+"/members/"+reviewer.id, nil).expect(t, 403)
	reviewer.hit(t, "GET", w+"/members", nil).expect(t, 403)
	capture := testUUID()
	recID := testUUID()
	rec := w + "/recordings/" + recID
	initial := map[string]any{"capture_id": capture, "mode": "both", "max_active_ms": 40_000}
	first := member.hit(t, "PUT", rec+"/capture", initial).expect(t, 201).object(t)
	retry := member.hit(t, "PUT", rec+"/capture", initial).expect(t, 200).object(t)
	if first["lease_until"] != retry["lease_until"] {
		t.Fatal("retry extended the original lease")
	}
	member.hit(t, "PUT", other+"/recordings/"+testUUID()+"/capture", initial).expect(t, 409)
	reviewer.hit(t, "GET", rec, nil).expect(t, 404)
	scope := w + "/reviewer-assignments/" + reviewer.id + "/" + member.id
	owner.hit(t, "PUT", scope, nil).expect(t, 204)
	owner.hit(t, "PUT", scope, nil).expect(t, 204)
	reviewer.hit(t, "GET", rec, nil).expect(t, 404)
	owner.hit(t, "GET", rec, nil).expect(t, 404)
	member.hit(t, "POST", rec+"/capture/renew", map[string]any{"capture_id": capture}).expect(t, 200)
	if _, err := admin.Exec(t.Context(), `UPDATE screen_track.recording_leases
		SET expires_at = clock_timestamp() - interval '1 second' WHERE workspace_id = $1 AND recording_id = $2`, wID, recID); err != nil {
		t.Fatal(err)
	}
	member.hit(t, "POST", rec+"/capture/renew", map[string]any{"capture_id": capture}).expect(t, 409)
	newCapture := testUUID()
	resume := map[string]any{"capture_id": newCapture, "previous_capture_id": capture, "mode": "both", "max_active_ms": 40_000}
	member.hit(t, "PUT", rec+"/capture", resume).expect(t, 200)
	member.hit(t, "PUT", rec+"/finish", map[string]any{"capture_id": capture, "status": "local_finalized", "active_ms": 30_000}).expect(t, 409)
	member.hit(t, "PUT", rec+"/finish", map[string]any{"capture_id": newCapture, "status": "local_finalized", "active_ms": 40_001}).expect(t, 409)
	finish := map[string]any{"capture_id": newCapture, "status": "local_finalized", "active_ms": 30_000}
	recording := member.hit(t, "PUT", rec+"/finish", finish).expect(t, 200).object(t)
	if recording["status"] != "local_finalized" || recording["cloud_playable"] != false || recording["active_ms"] != float64(30_000) ||
		recording["capture_id"] != nil {
		t.Fatalf("unexpected recording representation: %v", recording)
	}
	member.hit(t, "PUT", rec+"/finish", finish).expect(t, 200)
	owner.hit(t, "GET", rec, nil).expect(t, 200)
	reviewer.hit(t, "GET", rec, nil).expect(t, 200)
	coordinator.hit(t, "GET", rec, nil).expect(t, 404)
	coordinator.hit(t, "GET", w+"/usage", nil).expect(t, 200)
	reviewer.hit(t, "GET", w+"/usage", nil).expect(t, 403)
	owner.hit(t, "PUT", w+"/recordings/"+testUUID()+"/capture", initial).expect(t, 409)
	loc, err := time.LoadLocation("America/Santiago")
	if err != nil {
		t.Fatal(err)
	}
	day := time.Now().In(loc).Format("2006-01-02")
	cal := reviewer.hit(t, "GET", w+"/calendar?month="+day[:7], nil).expect(t, 200).object(t)
	if days := cal["days"].([]any); len(days) != 1 || days[0].(map[string]any)["day"] != day ||
		days[0].(map[string]any)["sessions"] != float64(1) {
		t.Fatalf("Both should be counted as one session in the workspace calendar: %v", cal)
	}
	owner.hit(t, "GET", w+"/recordings?date="+day, nil).expect(t, 200)
	owner.hit(t, "DELETE", scope, nil).expect(t, 204)
	reviewer.hit(t, "GET", rec, nil).expect(t, 404)
	assertRowIsolation(t, data, coordinator.session(), wID, otherID)
	parallel := make(chan int, 2)
	for _, base := range []string{w, other} {
		go func() {
			reply, err := member.request("PUT", base+"/recordings/"+testUUID()+"/capture", testOrigin,
				map[string]any{"capture_id": testUUID(), "mode": "fast", "max_active_ms": 10_000})
			if err != nil {
				parallel <- 0
				return
			}
			parallel <- reply.status
		}()
	}
	left, right := <-parallel, <-parallel
	if min(left, right) != 201 || max(left, right) != 409 {
		t.Fatalf("account lease race returned %d and %d", left, right)
	}
	coordinator.hit(t, "DELETE", w+"/members/"+member.id, nil).expect(t, 204)
	member.hit(t, "GET", w, nil).expect(t, 404)
	accept(member, token, 404)
	usage := owner.hit(t, "GET", w+"/usage", nil).expect(t, 200).object(t)
	if usage["used_ms"] != float64(30_000) || usage["reserved_ms"] != float64(0) {
		t.Fatalf("offboarding should release unfinished reservations: %v", usage)
	}
	transferPath := w + "/ownership-transfer"
	transfer := owner.hit(t, "POST", transferPath, map[string]any{"account_id": reviewer.id}).expect(t, 201).object(t)
	acceptPath := transferPath + "/" + transfer["id"].(string) + "/accept"
	reviewer.hit(t, "POST", acceptPath, nil).expect(t, 403)
	reviewer.elevate(t, p)
	reviewer.hit(t, "POST", acceptPath, nil).expect(t, 200)
	if got := owner.hit(t, "GET", w, nil).expect(t, 200).object(t)["role"]; got != "member" {
		t.Fatalf("previous owner role is %s", got)
	}
	reviewer.hit(t, "GET", w+"/audit", nil).expect(t, 200)
	reviewer.hit(t, "POST", w+"/archive", nil).expect(t, 204)
	owner.hit(t, "GET", w, nil).expect(t, 404)
	reviewer.hit(t, "POST", "/api/v1/auth/logout", nil).expect(t, 204)
	reviewer.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	t.Run("concurrent admission limit", func(t *testing.T) {
		var slots int32
		if err := admin.QueryRow(t.Context(), "SELECT count(*) + 1 FROM screen_track.accounts").Scan(&slots); err != nil {
			t.Fatal(err)
		}
		codes := make(chan string, 2)
		for i := range 2 {
			go func() {
				subject := fmt.Sprintf("admission-%s-%d", run, i)
				var id string
				err := data.Pool.QueryRow(t.Context(),
					"SELECT screen_track.provision_account($1,$2,$3,$4,$5)::text", p.server.URL, subject, subject+"@example.test", subject, slots).Scan(&id)
				if err == nil {
					codes <- "created"
				} else {
					codes <- errorClass(err)
				}
			}()
		}
		a, b := <-codes, <-codes
		if a == b || (a != "created" && b != "created") || (a != "postgres:ST002" && b != "postgres:ST002") {
			t.Fatalf("admission race returned %s and %s", a, b)
		}
	})
}
func assertRowIsolation(t *testing.T, data *store.Store, token, scopedID, foreignID string) {
	t.Helper()
	tx, err := data.Pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	if _, err := tx.Exec(t.Context(), "SELECT screen_track.bind_session($1)", identity.HashToken(token)); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), "SELECT set_config('screen_track.workspace', $1, true)", scopedID); err != nil {
		t.Fatal(err)
	}
	var visible int
	if err := tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.workspaces WHERE id = $1", foreignID).Scan(&visible); err != nil || visible != 0 {
		t.Fatalf("other workspace visible under runtime role: %d, %v", visible, err)
	}
	if err := tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.recordings WHERE workspace_id = $1", scopedID).Scan(&visible); err != nil || visible != 0 {
		t.Fatalf("coordinator saw someone else's recording through runtime SQL: %d, %v", visible, err)
	}
}
func TestConfigurationLoadsEnvironment(t *testing.T) {
	// These settings exercise the same config.Load entry point as cmd/api.
	for key, value := range map[string]string{
		"APP_ENV":                          "development",
		"APP_ORIGIN":                       "http://localhost:5173",
		"HTTP_ADDR":                        "127.0.0.1:8080",
		"DATABASE_URL":                     "postgresql://screen_track_app:configuration-test@127.0.0.1:55444/screen_track?sslmode=disable",
		"OIDC_ISSUER":                      "http://localhost:8180/realms/screen-track",
		"OIDC_CLIENT_ID":                   "configuration-client",
		"OIDC_CLIENT_SECRET":               "actual-environment-secret",
		"OIDC_STEP_UP_ACR":                 "2",
		"OIDC_ALLOWED_EMAIL_DOMAINS":       "example.test",
		"TRUSTED_PROXY_IP":                 "",
		"DATABASE_MAX_CONNS":               "8",
		"ACCOUNT_ADMISSION_LIMIT":          "50",
		"BUSINESS_WORKSPACE_LIMIT":         "3",
		"WORKSPACE_MEMBER_LIMIT":           "12",
		"MONTHLY_ACTIVE_HOURS_LIMIT":       "100",
		"SESSION_ACTIVE_HOURS_LIMIT":       "4",
		"WORKSPACE_OPEN_RESERVATION_LIMIT": "5",
		"SESSION_TTL_HOURS":                "2",
		"CAPTURE_LEASE_SECONDS":            "60",
		"RECORDING_RESERVATION_HOURS":      "12",
	} {
		t.Setenv(key, value)
	}
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.OIDCClientSecret != os.Getenv("OIDC_CLIENT_SECRET") {
		t.Fatal("the identity client secret was not read from the environment")
	}
	if cfg.DatabaseMaxConns != 8 || cfg.AdmissionLimit != 50 ||
		cfg.BusinessLimit != 3 || cfg.MemberLimit != 12 || cfg.MaxOpenReservations != 5 {
		t.Fatal("configured resource limits were not assigned")
	}
	if cfg.MonthlyActiveLimitMS != (100*time.Hour).Milliseconds() ||
		cfg.MaxSessionActiveMS != (4*time.Hour).Milliseconds() ||
		cfg.SessionTTL != 2*time.Hour || cfg.CaptureLeaseTTL != time.Minute ||
		cfg.ReservationTTL != 12*time.Hour {
		t.Fatal("configured time limits have incorrect values or units")
	}
	t.Run("private media root must be absolute", func(t *testing.T) {
		t.Setenv("MEDIA_ROOT", "relative/public")
		if _, err := config.Load(); err == nil {
			t.Fatal("relative media root was accepted")
		}
	})
	t.Run("client secret is required", func(t *testing.T) {
		t.Setenv("OIDC_CLIENT_SECRET", "")
		if _, err := config.Load(); err == nil {
			t.Fatal("an absent identity client secret was accepted")
		}
	})
	t.Run("invalid limits are rejected", func(t *testing.T) {
		t.Setenv("DATABASE_MAX_CONNS", "0")
		if _, err := config.Load(); err == nil {
			t.Fatal("an invalid database connection limit was accepted")
		}
	})
	t.Run("session must fit monthly budget", func(t *testing.T) {
		t.Setenv("MONTHLY_ACTIVE_HOURS_LIMIT", "1")
		if _, err := config.Load(); err == nil {
			t.Fatal("a session larger than the monthly budget was accepted")
		}
	})
	t.Run("production database requires verified TLS", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("APP_ORIGIN", "https://screen.example.test")
		t.Setenv("OIDC_ISSUER", "https://identity.example.test")
		if _, err := config.Load(); err == nil {
			t.Fatal("production accepted a database URL with disabled TLS")
		}
		t.Setenv("DATABASE_URL", "postgresql://screen_track_app:configuration-test@db.example.test/screen_track?sslmode=verify-full")
		if _, err := config.Load(); err != nil {
			t.Fatalf("production rejected a valid configuration: %v", err)
		}
	})
}
