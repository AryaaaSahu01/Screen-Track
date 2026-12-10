package httpapi

import (
	"context"
	"os"
	"testing"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/jackc/pgx/v5"
)

// Real signed issuer, HTTP authorization and restricted PostgreSQL roles.
func TestRecordingSummary(t *testing.T) {
	f := newEncryptionFixture(t)
	owner, coordinator, reviewer, member, outsider := f.login(t, "summary-owner"), f.login(t, "summary-coordinator"), f.login(t, "summary-reviewer"), f.login(t, "summary-member"), f.login(t, "summary-outsider")
	makeWorkspace := func(a signedIn) string {
		return a.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Summary fixture", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	}
	one, two := makeWorkspace(owner), makeWorkspace(coordinator)
	invite := func(o, a signedIn, w, role string) {
		o.elevate(t, f.issuer)
		token := identity.NewToken()
		o.hit(t, "POST", "/api/v1/workspaces/"+w+"/invitations", map[string]any{"email": a.email, "role": role, "token": token}).expect(t, 201)
		a.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, 200)
	}
	invite(owner, coordinator, one, "coordinator")
	invite(owner, reviewer, one, "reviewer")
	invite(owner, member, one, "member")
	invite(coordinator, owner, two, "member")
	invite(coordinator, member, two, "reviewer")
	invite(coordinator, reviewer, two, "member")
	record := func(a signedIn, w, mode, status string) {
		p := "/api/v1/workspaces/" + w + "/recordings/" + testUUID()
		capture := testUUID()
		a.hit(t, "PUT", p+"/capture", map[string]any{"capture_id": capture, "mode": mode, "max_active_ms": 10000}).expect(t, 201)
		if status != "open" {
			body := map[string]any{"capture_id": capture, "status": status}
			if status == "local_finalized" {
				body["active_ms"] = 1000
			}
			a.hit(t, "PUT", p+"/finish", body).expect(t, 200)
		}
	}
	record(owner, one, "fast", "local_finalized")
	record(coordinator, one, "fast", "local_finalized")
	record(reviewer, one, "both", "local_finalized")
	record(member, one, "both", "local_finalized")
	record(member, one, "screenshots", "local_finalized")
	record(coordinator, two, "fast", "local_finalized")
	record(owner, two, "both", "local_finalized")
	record(member, two, "fast", "local_finalized")
	record(member, one, "fast", "abandoned")
	record(owner, one, "fast", "open")
	owner.hit(t, "PUT", "/api/v1/workspaces/"+one+"/reviewer-assignments/"+reviewer.id+"/"+member.id, nil).expect(t, 204)
	coordinator.hit(t, "PUT", "/api/v1/workspaces/"+two+"/reviewer-assignments/"+member.id+"/"+owner.id, nil).expect(t, 204)
	count := func(a signedIn, want int) {
		t.Helper()
		reply := a.hit(t, "GET", "/api/v1/recordings/summary", nil).expect(t, 200)
		obj := reply.object(t)
		if len(obj) != 1 || obj["visible_business_sessions"] != float64(want) {
			t.Fatalf("summary want %d, got %v", want, obj)
		}
		visible := 0
		for _, raw := range a.hit(t, "GET", "/api/v1/workspaces", nil).expect(t, 200).object(t)["items"].([]any) {
			ws := raw.(map[string]any)
			if ws["kind"] != "business" {
				continue
			}
			for _, r := range a.hit(t, "GET", "/api/v1/workspaces/"+ws["id"].(string)+"/recordings", nil).expect(t, 200).object(t)["items"].([]any) {
				if r.(map[string]any)["status"] == "local_finalized" {
					visible++
				}
			}
		}
		if visible != want {
			t.Fatalf("summary differs from authorized per-workspace visibility: %d != %d", want, visible)
		}
	}
	makeBrowser(t, f.api.URL).hit(t, "GET", "/api/v1/recordings/summary", nil).expect(t, 401)
	count(owner, 6)
	count(coordinator, 4)
	count(reviewer, 3)
	count(member, 4)
	count(outsider, 0)
	owner.hit(t, "GET", "/api/v1/recordings/summary?actor="+member.id, nil).expect(t, 400)
	// No upload was required for any finalized session; Both remains one row.
	owner.hit(t, "PUT", "/api/v1/workspaces/"+one+"/members/"+reviewer.id+"/role", map[string]any{"role": "member"}).expect(t, 204)
	count(reviewer, 1)
	owner.hit(t, "DELETE", "/api/v1/workspaces/"+one+"/members/"+member.id, nil).expect(t, 204)
	count(member, 2)
	count(owner, 6)
	coordinator.hit(t, "POST", "/api/v1/workspaces/"+two+"/archive", nil).expect(t, 204)
	count(owner, 5)
	count(coordinator, 1)
	count(member, 0)
	// The runtime cannot bypass tenant RLS; the count capability exposes only a scalar.
	app, err := pgx.Connect(t.Context(), os.Getenv("INTEGRATION_APP_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close(context.Background())
	tx, err := app.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	hash := identity.HashToken(owner.session())
	if _, err = tx.Exec(t.Context(), "SELECT * FROM screen_track.bind_session($1)", hash); err != nil {
		t.Fatal(err)
	}
	var bare, summary int64
	if err = tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.recordings").Scan(&bare); err != nil || bare != 0 {
		t.Fatalf("tenantless RLS broadened: %d %v", bare, err)
	}
	if err = tx.QueryRow(t.Context(), "SELECT screen_track.visible_business_sessions()").Scan(&summary); err != nil || summary != 5 {
		t.Fatalf("runtime count %d %v", summary, err)
	}
	tx.Rollback(t.Context())
	if err = f.worker.QueryRow(t.Context(), "SELECT screen_track.visible_business_sessions()").Scan(&summary); err == nil {
		t.Fatal("worker received API count capability")
	}
	var public bool
	if err = f.admin.QueryRow(t.Context(), "SELECT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='screen_track.visible_business_sessions()'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE')").Scan(&public); err != nil || public {
		t.Fatalf("PUBLIC count privilege: %v %v", public, err)
	}
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.accounts SET disabled_at=clock_timestamp() WHERE id=$1", reviewer.id); err != nil {
		t.Fatal(err)
	}
	reviewer.hit(t, "GET", "/api/v1/recordings/summary", nil).expect(t, 401)
	t.Log("summary equivalence: all roles/two workspaces, Both/no media, open/abandoned, changed role, offboarding, archive, account isolation, disabled actor, runtime RLS and worker/PUBLIC denial")
}
