package httpapi

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"sync"
	"testing"
	"time"
)

func TestStoppedCompanyAdmission(t *testing.T) {
	f := newEncryptionFixture(t)
	f.api.Config.Handler.(*Server).cfg.MonthlyActiveLimitMS = 2000
	a := f.login(t, "stopped-admission")
	_, key := enrollFixtureKey(t, f, a)
	wid := a.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Stopped admission", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	claim := encryptedmedia.StoppedClaim{Version: 1, AccountID: a.id, WorkspaceID: wid, RecordingID: testUUID(), RequestID: testUUID(), Mode: "both", ActiveMS: 2000, ClientStartedMS: time.Now().Add(-48 * time.Hour).UnixMilli(), ClientStoppedMS: time.Now().Add(-48*time.Hour).UnixMilli() + 2000, SigningKeyID: encryptedmedia.KeyID(key.Public().(ed25519.PublicKey))}
	request := func(c encryptedmedia.StoppedClaim) map[string]any {
		b, err := c.SigningBytes()
		if err != nil {
			t.Fatal(err)
		}
		return map[string]any{"claim": c, "signature": base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, b))}
	}
	path := "/api/v1/workspaces/" + wid + "/recordings/" + claim.RecordingID + "/admit-stopped"
	body := request(claim)
	first := a.hit(t, "POST", path, body).expect(t, 201).object(t)
	replay := a.hit(t, "POST", path, body).expect(t, 200).object(t)
	if first["admitted_at"] != replay["admitted_at"] {
		t.Fatal("retry changed accounting time")
	}
	var group sync.WaitGroup
	results := make(chan int, 6)
	for i := 0; i < 6; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			r, err := a.request("POST", path, testOrigin, body)
			if err != nil {
				results <- 0
			} else {
				results <- r.status
			}
		}()
	}
	group.Wait()
	close(results)
	for status := range results {
		if status != 200 {
			t.Fatalf("concurrent admission retry returned%d", status)
		}
	}
	var captureNull bool
	var leases int
	var active int64
	var origin string
	var admitted time.Time
	if err := f.admin.QueryRow(t.Context(), "SELECT capture_id IS NULL,active_ms,admission_kind,started_at FROM screen_track.recordings WHERE workspace_id=$1 AND id=$2", wid, claim.RecordingID).Scan(&captureNull, &active, &origin, &admitted); err != nil || !captureNull || active != 2000 || origin != "stopped" || time.Since(admitted) > time.Minute {
		t.Fatal("fabricated capture or backdated accounting", err)
	}
	if err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.recording_leases WHERE recording_id=$1", claim.RecordingID).Scan(&leases); err != nil || leases != 0 {
		t.Fatal("stopped admission created a live lease", err)
	}
	claim.ActiveMS = 1000
	a.hit(t, "POST", path, request(claim)).expect(t, 409)
	claim.ActiveMS = 2000
	claim.RequestID = testUUID()
	a.hit(t, "POST", path, request(claim)).expect(t, 409)
	claim.RequestID = body["claim"].(encryptedmedia.StoppedClaim).RequestID
	wrong := request(claim)
	wrong["signature"] = base64.RawURLEncoding.EncodeToString(make([]byte, 64))
	a.hit(t, "POST", path, wrong).expect(t, 400)
	other := f.login(t, "stopped-foreign")
	other.hit(t, "POST", path, body).expect(t, 404)
	_, otherKey := enrollFixtureKey(t, f, other)
	wrongKey := claim
	wrongKey.SigningKeyID = encryptedmedia.KeyID(otherKey.Public().(ed25519.PublicKey))
	bytes, err := wrongKey.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	a.hit(t, "POST", path, map[string]any{"claim": wrongKey, "signature": base64.RawURLEncoding.EncodeToString(ed25519.Sign(otherKey, bytes))}).expect(t, 403)
	// Same request must conflict across workspaces, not create a hidden second row.
	second := a.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Second admission scope", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	claim.WorkspaceID = second
	conflict := a.hit(t, "POST", "/api/v1/workspaces/"+second+"/recordings/"+claim.RecordingID+"/admit-stopped", request(claim)).expect(t, 409).object(t)
	if conflict["code"] != "idempotency_conflict" {
		t.Fatal("cross-workspace request conflict lost its stable contract")
	}
	claim.WorkspaceID = wid
	claim.RecordingID = testUUID()
	claim.RequestID = testUUID()
	a.hit(t, "POST", "/api/v1/workspaces/"+wid+"/recordings/"+claim.RecordingID+"/admit-stopped", request(claim)).expect(t, 409)
	var total int64
	if err := f.admin.QueryRow(t.Context(), "SELECT sum(active_ms) FROM screen_track.recordings WHERE workspace_id=$1", wid).Scan(&total); err != nil || total != 2000 {
		t.Fatal("Both/retry/quota accounting changed", err)
	}
	day := time.UnixMilli(claim.ClientStartedMS).UTC().Format("2006-01-02")
	page := a.hit(t, "GET", "/api/v1/workspaces/"+wid+"/recordings?date="+day, nil).expect(t, 200).object(t)
	if len(page["items"].([]any)) != 1 {
		t.Fatal("capture-date filter did not use client provenance")
	}
	calendar := a.hit(t, "GET", "/api/v1/workspaces/"+wid+"/calendar?month="+day[:7], nil).expect(t, 200).object(t)
	if days := calendar["days"].([]any); len(days) != 1 || days[0].(map[string]any)["day"] != day || days[0].(map[string]any)["sessions"] != float64(1) {
		t.Fatal("Both capture calendar counted incorrectly")
	}
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.media_signing_keys SET revoked_at=clock_timestamp() WHERE account_id=$1 AND key_id=$2", a.id, claim.SigningKeyID); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "POST", path, body).expect(t, 403)
}

func TestCompanyDeleteOwnerFreshMFA(t *testing.T) {
	f, a, rec, id, _ := readyAccessFixture(t)
	if _, err := f.admin.Exec(t.Context(), "UPDATE screen_track.sessions SET elevated_until=clock_timestamp()-interval '1 second' WHERE account_id=$1", a.id); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "DELETE", rec+"/media/fast", map[string]any{"request_id": testUUID()}).expect(t, 403)
	var state string
	if err := f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", id).Scan(&state); err != nil || state != "ready" {
		t.Fatal("MFA denial mutated media", err)
	}
	a.elevate(t, f.issuer)
	request := map[string]any{"request_id": testUUID()}
	a.hit(t, "DELETE", rec+"/media/fast", request).expect(t, 204)
	a.hit(t, "DELETE", rec+"/media/fast", request).expect(t, 204)
	if _, err := f.admin.Exec(t.Context(), "UPDATE screen_track.sessions SET elevated_until=clock_timestamp()-interval '1 second' WHERE account_id=$1", a.id); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "DELETE", rec+"/media/fast", request).expect(t, 403)
}

func TestCompanyDeleteDatabaseFreshMFA(t *testing.T) {
	f, a, rec, id, _ := readyAccessFixture(t)
	if _, err := f.admin.Exec(t.Context(), "UPDATE screen_track.sessions SET elevated_until=clock_timestamp()-interval '1 second' WHERE account_id=$1", a.id); err != nil {
		t.Fatal(err)
	}
	tx, err := f.uploads.Pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(t.Context(), "SELECT * FROM screen_track.bind_session($1)", identity.HashToken(a.session())); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.workspace',$1,true)", rec[19:55]); err != nil {
		t.Fatal(err)
	}
	var changed bool
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.media_delete($1,1)", id).Scan(&changed); err != nil || changed {
		t.Fatal("restricted DB capability permitted deletion without fresh MFA", err)
	}
}

func TestCompanyRecorderCannotDelete(t *testing.T) {
	f, a, rec, id, _ := readyAccessFixture(t)
	b := f.login(t, "company-owner")
	b.elevate(t, f.issuer)
	w := rec[:55]
	token := identity.NewToken()
	a.hit(t, "POST", w+"/invitations", map[string]any{"email": b.email, "role": "member", "token": token}).expect(t, 201)
	b.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, 200)
	transfer := a.hit(t, "POST", w+"/ownership-transfer", map[string]any{"account_id": b.id}).expect(t, 201).object(t)["id"].(string)
	b.hit(t, "POST", w+"/ownership-transfer/"+transfer+"/accept", nil).expect(t, 200)
	a.hit(t, "DELETE", rec+"/media/fast", map[string]any{"request_id": testUUID()}).expect(t, 403)
	tx, err := f.uploads.Pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(t.Context(), "SELECT * FROM screen_track.bind_session($1)", identity.HashToken(a.session())); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.workspace',$1,true)", rec[19:55]); err != nil {
		t.Fatal(err)
	}
	var changed bool
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.media_delete($1,1)", id).Scan(&changed); err != nil || changed {
		t.Fatal("recorder gained restricted DB deletion", err)
	}
	if err = tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	b.hit(t, "DELETE", rec+"/media/fast", map[string]any{"request_id": testUUID()}).expect(t, 204)
}
