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

func TestAuthSessionsIntegration(t *testing.T) {
	owner, app := os.Getenv("INTEGRATION_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_APP_DATABASE_URL")
	if owner == "" && app == "" {
		t.Skip("requires explicit isolated owner/app/worker PostgreSQL connections")
	}
	oc, e := pgx.ParseConfig(owner)
	if e != nil || !strings.HasSuffix(oc.Database, "_test") {
		t.Fatal("isolated owner connection required")
	}
	ac, e := pgx.ParseConfig(app)
	if e != nil || ac.Database != oc.Database || ac.Host != oc.Host {
		t.Fatal("matching restricted app connection required")
	}
	admin, e := pgx.Connect(t.Context(), owner)
	if e != nil {
		t.Fatal("owner connection unavailable")
	}
	defer admin.Close(t.Context())
	for range 2 {
		if e = migrations.Run(t.Context(), admin); e != nil {
			t.Fatal(e)
		}
	}
	data, e := store.Open(t.Context(), app, 8)
	if e != nil {
		t.Fatal(e)
	}
	defer data.Pool.Close()
	issuer := newTestIssuer(t)
	var count int32
	if e = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.accounts").Scan(&count); e != nil {
		t.Fatal(e)
	}
	cfg := config.Config{Origin: testOrigin, OIDCIssuer: issuer.server.URL, OIDCClientID: testClientID, OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR, EmailSignupEnabled: true, GoogleAuthEnabled: true, GoogleBrokerAlias: "configured-google", AdmissionLimit: count + 20, SessionTTL: time.Hour}
	provider, e := identity.Open(t.Context(), cfg)
	if e != nil {
		t.Fatal(e)
	}
	api := httptest.NewServer(New(cfg, data, provider, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer api.Close()
	run := testUUID()
	subject := "auth-" + run
	email := "auth-" + run + "@verified-outside.test"
	start := func(b testBrowser, method, sub, mail, sid string, iat int64) testReply {
		t.Helper()
		begin := b.hit(t, "POST", "/api/v1/auth/"+method, map[string]any{}).expect(t, 200).object(t)
		location := begin["authorization_url"].(string)
		u, _ := url.Parse(location)
		if method == "register" && u.Query().Get("prompt") != "create" {
			t.Fatal("provider registration not requested")
		}
		if method == "google" && u.Query().Get("kc_idp_hint") != "configured-google" {
			t.Fatal("fixed Google broker not requested")
		}
		path := issuer.authorize(t, location, sub, mail, map[string]any{"sid": sid, "iat": iat, "acr": testACR})
		return b.hit(t, "GET", path, nil)
	}
	b := makeBrowser(t, api.URL)
	now := time.Now().Unix()
	start(b, "register", subject, email, "session-one", now).expect(t, 303)
	me := b.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)
	if me["elevated"] != false {
		t.Fatal("registration must not elevate even if provider claims MFA")
	}
	account := me["id"].(string)
	other := makeBrowser(t, api.URL)
	start(other, "google", "other-"+subject, "other-"+email, "session-other", now).expect(t, 303)
	if other.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)["elevated"] != false {
		t.Fatal("Google must issue ordinary sessions")
	}
	var personal int
	if e = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.workspaces WHERE owner_id=$1 AND kind='personal'", account).Scan(&personal); e != nil || personal != 1 {
		t.Fatal("personal workspace invariant", e)
	}
	conflict := makeBrowser(t, api.URL)
	start(conflict, "google", "foreign-"+subject, email, "foreign-session", now).expect(t, 409)
	logout := func(claims map[string]any, want int) {
		t.Helper()
		raw := signedLogout(t, issuer, claims)
		request, _ := http.NewRequest("POST", api.URL+"/api/v1/auth/backchannel-logout", strings.NewReader(url.Values{"logout_token": {raw}}.Encode()))
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		res, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("backchannel status=%d want=%d", res.StatusCode, want)
		}
	}
	claims := func(sub, sid, jti string, iat int64) map[string]any {
		return map[string]any{"iss": issuer.server.URL, "aud": testClientID, "sub": sub, "sid": sid, "jti": jti, "iat": iat, "exp": time.Now().Add(2 * time.Minute).Unix(), "events": map[string]any{"http://schemas.openid.net/event/backchannel-logout": map[string]any{}}}
	}
	logout(claims(subject, "session-one", "first-"+run, now), 200)
	b.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	other.hit(t, "GET", "/api/v1/me", nil).expect(t, 200)
	// Lost acknowledgements/replays must never revoke a newer provider authentication.
	start(b, "register", subject, email, "session-one", now+2).expect(t, 303)
	logout(claims(subject, "session-one", "first-"+run, now), 200)
	logout(claims(subject, "session-one", "delayed-"+run, now), 200)
	b.hit(t, "GET", "/api/v1/me", nil).expect(t, 200)
	// A callback carrying the old provider generation cannot resurrect a logged-out session.
	stale := makeBrowser(t, api.URL)
	start(stale, "register", subject, email, "session-one", now).expect(t, 401)
	mismatched := claims(subject, "session-other", "mismatch-"+run, now+3)
	logout(mismatched, 200)
	other.hit(t, "GET", "/api/v1/me", nil).expect(t, 200)
	subOnly := claims(subject, "", "subject-"+run, now+3)
	delete(subOnly, "sid")
	logout(subOnly, 200)
	b.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	sidOnly := claims("", "session-other", "sid-"+run, now+3)
	delete(sidOnly, "sub")
	logout(sidOnly, 200)
	other.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)

	// Concurrent completion and logout serialize through the provider generation fence.
	for i := range 3 {
		racer := makeBrowser(t, api.URL)
		sid := fmt.Sprintf("race-%s-%d", run, i)
		issued := time.Now().Unix()
		raceSubject := fmt.Sprintf("%s-race-%d", subject, i)
		raceEmail := fmt.Sprintf("race-%d-%s", i, email)
		start(racer, "register", raceSubject, raceEmail, sid, issued).expect(t, 303)
		begin := racer.hit(t, "POST", "/api/v1/auth/register", map[string]any{}).expect(t, 200).object(t)
		callback := issuer.authorize(t, begin["authorization_url"].(string), raceSubject, raceEmail, map[string]any{"sid": sid, "iat": issued})
		raw := signedLogout(t, issuer, claims(raceSubject, sid, fmt.Sprintf("race-jti-%s-%d", run, i), issued))
		type outcome struct {
			status int
			err    error
		}
		done := make(chan outcome, 2)
		go func() { reply, e := racer.request("GET", callback, testOrigin, nil); done <- outcome{reply.status, e} }()
		go func() {
			request, _ := http.NewRequest("POST", api.URL+"/api/v1/auth/backchannel-logout", strings.NewReader(url.Values{"logout_token": {raw}}.Encode()))
			request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			reply, e := http.DefaultClient.Do(request)
			if e != nil {
				done <- outcome{0, e}
				return
			}
			reply.Body.Close()
			done <- outcome{reply.StatusCode, nil}
		}()
		for range 2 {
			out := <-done
			if out.err != nil || out.status != 200 && out.status != 303 && out.status != 401 {
				t.Fatal("callback/logout race failed", out.status)
			}
		}
		racer.hit(t, "GET", "/api/v1/me", nil).expect(t, 401)
	}
	// Exact exception only; normal browser mutations still require Origin.
	normal, _ := b.request("POST", "/api/v1/auth/logout", "", nil)
	normal.expect(t, 403)
	for _, relation := range []string{"provider_logout_replays", "provider_logout_fences"} {
		if _, err := data.Pool.Exec(t.Context(), "SELECT * FROM screen_track."+relation); err == nil {
			t.Fatal("runtime exposed private logout state")
		}
	}

	worker, err := pgx.Connect(t.Context(), os.Getenv("INTEGRATION_WORKER_DATABASE_URL"))
	if err != nil {
		t.Fatal("explicit restricted worker connection required")
	}
	defer worker.Close(t.Context())
	for _, relation := range []string{"provider_logout_replays", "provider_logout_fences"} {
		if _, err := worker.Exec(t.Context(), "SELECT * FROM screen_track."+relation); err == nil {
			t.Fatal("worker exposed private logout state")
		}
	}
	for _, function := range []string{"screen_track.apply_provider_logout(text,text,text,text,bigint,bytea,bigint)", "screen_track.issue_provider_session(uuid,bytea,bytea,integer,integer,text,text,text,text,bigint)"} {
		var allowed bool
		if err := worker.QueryRow(t.Context(), "SELECT has_function_privilege(current_user,$1,'EXECUTE')", function).Scan(&allowed); err != nil || allowed {
			t.Fatal("worker has authentication mutation capability", err)
		}
	}
	var legacy bool
	if e = data.Pool.QueryRow(t.Context(), "SELECT has_function_privilege(current_user,'screen_track.issue_session(uuid,bytea,bytea,integer,integer)','EXECUTE')").Scan(&legacy); e != nil || legacy {
		t.Fatal("runtime retained legacy unbound issuance")
	}
	if e = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.workspaces WHERE owner_id=$1 AND kind='personal'", account).Scan(&personal); e != nil || personal != 1 {
		t.Fatal("logout changed account/workspace data")
	}

	t.Log(fmt.Sprintf("real PostgreSQL: email/Google initiation ordinary sessions; provider SID/sub logout, duplicate/delayed revocation, newer-session survival, callback fencing and private runtime state verified (%s)", run))
}
