package httpapi

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/db/migrations"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/config"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/media"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type encryptionFixture struct {
	admin   *pgx.Conn
	worker  *pgxpool.Pool
	uploads *media.Service
	cfg     config.Config
	api     *httptest.Server
	issuer  *testIssuer
	actors  map[string]signedIn
}

func newEncryptionFixture(t *testing.T) *encryptionFixture {
	t.Helper()
	owner, app, worker := os.Getenv("INTEGRATION_OWNER_DATABASE_URL"), os.Getenv("INTEGRATION_APP_DATABASE_URL"), os.Getenv("INTEGRATION_WORKER_DATABASE_URL")
	if owner == "" && app == "" && worker == "" {
		t.Skip("real isolated PostgreSQL required")
	}
	parsed, err := pgx.ParseConfig(owner)
	if err != nil || !strings.HasSuffix(parsed.Database, "_test") || app == "" || worker == "" {
		t.Fatal("all isolated database roles required")
	}
	admin, err := pgx.Connect(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(context.Background()) })
	if err = migrations.Run(t.Context(), admin); err != nil {
		t.Fatal(err)
	}
	data, err := store.Open(t.Context(), app, 12)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(data.Pool.Close)
	pool, err := pgxpool.New(t.Context(), worker)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	issuer := newTestIssuer(t)
	var count int32
	if err = admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.accounts").Scan(&count); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{Origin: testOrigin, OIDCIssuer: issuer.server.URL, OIDCClientID: testClientID, OIDCClientSecret: testClientSecret, OIDCStepUpACR: testACR, AdmissionLimit: count + 100, BusinessLimit: 30, MemberLimit: 30, MonthlyActiveLimitMS: 100000000, MaxSessionActiveMS: 100000, MaxOpenReservations: 20, SessionTTL: time.Hour, CaptureLeaseTTL: time.Minute, ReservationTTL: time.Hour}
	cfg.Media = config.DefaultMedia(t.TempDir() + "/private")
	cfg.Media.AdoptLegacyRoot = true
	cfg.Media.MinFreeBytes = 1 << 20
	cfg.Media.ChunkBytes = 1024
	cfg.Media.MaxFileBytes = 1 << 20
	cfg.Media.StagingBytes = 64 << 20
	cfg.Media.StorageBytes = 128 << 20
	cfg.Media.MaxUploads = 256
	provider, err := identity.Open(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	uploads, err := media.NewService(t.Context(), cfg.Media, data.Pool, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(uploads.Close)
	api := httptest.NewServer(New(cfg, data, provider, slog.New(slog.NewJSONHandler(io.Discard, nil)), uploads))
	t.Cleanup(api.Close)
	f := &encryptionFixture{admin: admin, worker: pool, uploads: uploads, cfg: cfg, api: api, issuer: issuer, actors: map[string]signedIn{}}
	t.Cleanup(func() { f.cleanup(t) })
	return f
}

var encryptionPeerSequence atomic.Uint32

func (f *encryptionFixture) login(t *testing.T, label string) signedIn {
	t.Helper()
	name := label + testUUID()
	browser := makeBrowser(t, f.api.URL)
	// Distinct real loopback clients isolate persistent per-IP callback budgets.
	// Production auth and all rate limits still execute unchanged.
	n := encryptionPeerSequence.Add(1)
	dialer := &net.Dialer{Timeout: 10 * time.Second, LocalAddr: &net.TCPAddr{IP: net.IPv4(127, 77, byte(n>>8), byte(n))}}
	transport := &http.Transport{DialContext: dialer.DialContext}
	t.Cleanup(transport.CloseIdleConnections)
	browser.client.Transport = transport
	actor := browser.login(t, f.issuer, name, name+"@example.test")
	f.actors[actor.id] = actor
	return actor
}
func signingJWK(pub ed25519.PublicKey) map[string]any {
	return map[string]any{"kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(pub)}
}
func challengeProof(t *testing.T, c map[string]any, key ed25519.PrivateKey) map[string]any {
	t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(c["proof_bytes"].(string))
	if err != nil {
		t.Fatal(err)
	}
	return map[string]any{"challenge_id": c["id"], "signature": base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, raw))}
}

// Break caught: trusting an unproved/public-private key or a proof outside its
// fresh-MFA account/session/expiry/single-use boundary must fail real HTTP.
func TestSigningKeyEnrollment(t *testing.T) {
	f := newEncryptionFixture(t)
	a, b := f.login(t, "signer"), f.login(t, "other")
	a.hit(t, "GET", "/api/v1/me/signing-keys", nil).expect(t, 200)
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	input := map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)}
	a.hit(t, "POST", "/api/v1/me/signing-key-challenges", input).expect(t, 403)
	a.elevate(t, f.issuer)
	b.elevate(t, f.issuer)
	for _, jwk := range []map[string]any{
		{"kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(pub), "d": base64.RawURLEncoding.EncodeToString(key.Seed())},
		{"kty": "OKP", "crv": "X25519", "x": base64.RawURLEncoding.EncodeToString(pub)},
		{"kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(key)},
		{"kty": "OKP", "crv": "Ed25519", "x": "private-key-material"},
		{"kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(append([]byte{1}, make([]byte, 31)...))},
	} {
		a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": jwk}).expect(t, 400)
	}
	c := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", input).expect(t, 201).object(t)
	again := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", input).expect(t, 201).object(t)
	if c["id"] != again["id"] || c["proof_bytes"] != again["proof_bytes"] {
		t.Fatal("lost challenge acknowledgement changed proof")
	}
	pub2, key2, _ := ed25519.GenerateKey(rand.Reader)
	input["public_key"] = signingJWK(pub2)
	a.hit(t, "POST", "/api/v1/me/signing-key-challenges", input).expect(t, 409)
	proof := challengeProof(t, c, key)
	b.hit(t, "POST", "/api/v1/me/signing-keys", proof).expect(t, 404)
	forged := challengeProof(t, c, key2)
	a.hit(t, "POST", "/api/v1/me/signing-keys", forged).expect(t, 400)
	enrolled := a.hit(t, "POST", "/api/v1/me/signing-keys", proof).expect(t, 201).object(t)
	if enrolled["key_id"] != c["key_id"] {
		t.Fatal("enrollment changed key identity")
	}
	a.hit(t, "POST", "/api/v1/me/signing-keys", proof).expect(t, 409)
	otherChallenge := b.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)}).expect(t, 201).object(t)
	b.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, otherChallenge, key)).expect(t, 409) // same public identity cannot be reassigned
	originless, err := a.request("POST", "/api/v1/me/signing-key-challenges", "", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)})
	if err != nil {
		t.Fatal(err)
	}
	originless.expect(t, 403)
	b.hit(t, "DELETE", "/api/v1/me/signing-keys/"+c["key_id"].(string), nil).expect(t, 404)
	expired := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub2)}).expect(t, 201).object(t)
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.signing_key_challenges SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", expired["id"]); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, expired, key2)).expect(t, 409)
	sessionBound := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub2)}).expect(t, 201).object(t)
	a.elevate(t, f.issuer) // real signed-provider callback rotates only this browser's session
	a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, sessionBound, key2)).expect(t, 404)
	if _, err = f.admin.Exec(t.Context(), "UPDATE screen_track.sessions SET elevated_until=clock_timestamp()-interval '1 second' WHERE account_id=$1", a.id); err != nil {
		t.Fatal(err)
	}
	a.hit(t, "DELETE", "/api/v1/me/signing-keys/"+c["key_id"].(string), nil).expect(t, 403)
	a.elevate(t, f.issuer)
	a.hit(t, "DELETE", "/api/v1/me/signing-keys/"+c["key_id"].(string), nil).expect(t, 204)
	a.hit(t, "DELETE", "/api/v1/me/signing-keys/"+c["key_id"].(string), nil).expect(t, 204)
	revoked := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)}).expect(t, 201).object(t)
	a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, revoked, key)).expect(t, 409)
	fresh := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub2)}).expect(t, 201).object(t)
	a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, fresh, key2)).expect(t, 201)
}

func enrollFixtureKey(t *testing.T, f *encryptionFixture, a signedIn) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	a.elevate(t, f.issuer)
	public, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	c := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(public)}).expect(t, 201).object(t)
	a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, c, key)).expect(t, 201)
	return public, key
}
func encryptedRecord(t *testing.T, a signedIn, mode string) (string, string) {
	t.Helper()
	workspace := a.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Encrypted acceptance", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	path := "/api/v1/workspaces/" + workspace + "/recordings/" + testUUID()
	capture := testUUID()
	a.hit(t, "PUT", path+"/capture", map[string]any{"capture_id": capture, "mode": mode, "max_active_ms": 10000}).expect(t, 201)
	a.hit(t, "PUT", path+"/finish", map[string]any{"capture_id": capture, "status": "local_finalized", "active_ms": 2000}).expect(t, 200)
	return path, workspace
}

// These client keys/plaintexts are synthetic test-only values, never sent to
// production handlers. Golden WebCrypto tests independently check the transcript.
func encryptedFixtureArtifact(t *testing.T, a signedIn, workspace, rec, kind string, public ed25519.PublicKey, key ed25519.PrivateKey) (encryptedmedia.Descriptor, []byte, []byte) {
	t.Helper()
	secret := make([]byte, 32)
	prefix := make([]byte, 8)
	rand.Read(secret)
	rand.Read(prefix)
	plain := bytes.Repeat([]byte("synthetic local final bytes; not a video assertion\n"), 111)
	d := encryptedmedia.Descriptor{Version: 1, AEAD: "A256GCM", SignatureAlgorithm: "Ed25519", AccountID: a.id, WorkspaceID: workspace, RecordingID: rec[strings.LastIndex(rec, "/")+1:], ArtifactID: testUUID(), Artifact: kind, Generation: 1, SigningKeyID: encryptedmedia.KeyID(public), CiphertextBytes: int64(len(plain) + 16), CiphertextSHA256: strings.Repeat("0", 64), SegmentBytes: encryptedmedia.SegmentBytes, NoncePrefix: base64.RawURLEncoding.EncodeToString(prefix), KeyEnvelopes: []encryptedmedia.Envelope{}}
	ctx, err := d.Context()
	if err != nil {
		t.Fatal(err)
	}
	block, _ := aes.NewCipher(secret)
	gcm, _ := cipher.NewGCM(block)
	nonce := append(append([]byte{}, prefix...), 0, 0, 0, 1)
	aad := append([]byte("Screen-Track media segment v1\x00"), ctx...)
	aad = binary.BigEndian.AppendUint32(aad, 1)
	aad = binary.BigEndian.AppendUint32(aad, uint32(len(plain)))
	ciphertext := gcm.Seal(nil, nonce, plain, aad)
	d.CiphertextSHA256 = mediaHash(ciphertext)
	metaAAD := append([]byte("Screen-Track private metadata v1\x00"), ctx...)
	nonce[11] = 0
	d.PrivateMetadata = base64.RawURLEncoding.EncodeToString(gcm.Seal(nil, nonce, []byte("{\"title\":\"Private synthetic test recording\"}"), metaAAD))
	resignEncrypted(t, &d, key)
	return d, ciphertext, secret
}
func resignEncrypted(t *testing.T, d *encryptedmedia.Descriptor, key ed25519.PrivateKey) {
	t.Helper()
	msg, err := d.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	d.Signature = base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, msg))
}
func encryptedIntent(d encryptedmedia.Descriptor) map[string]any {
	return map[string]any{"request_id": d.ArtifactID, "encryption": d}
}
func uploadEncryptedBytes(t *testing.T, a signedIn, path string, data []byte) {
	t.Helper()
	for off := 0; off < len(data); off += 1024 {
		part := data[off:min(off+1024, len(data))]
		// Background validation/reconciliation can briefly hold the upload lock.
		// Retry only its documented transient code using the SAME chunk identity.
		headers := mediaChunkHeaders(testUUID(), part)
		for attempt := 0; ; attempt++ {
			reply := mediaBinary(t, a.testBrowser, "PUT", path+"/chunks/"+strconv.Itoa(off), part, headers)
			if reply.status == 204 {
				break
			}
			if reply.status != 409 || reply.object(t)["code"] != "upload_busy" || attempt == 4 {
				reply.expect(t, 204)
				break
			}
			seconds, err := strconv.Atoi(reply.header.Get("Retry-After"))
			if err != nil || seconds < 1 || seconds > 5 {
				t.Fatal("invalid busy retry bound")
			}
			timer := time.NewTimer(time.Duration(seconds) * time.Second)
			select {
			case <-timer.C:
			case <-t.Context().Done():
				timer.Stop()
				t.Fatal("chunk retry cancelled")
			}
		}
	}
}

// Break caught: treating signed ciphertext as ffprobe video, omitting context
// checks, accepting fallback plaintext, or charging each Both artifact again.
func TestEncryptedMediaIntake(t *testing.T) {
	f := newEncryptionFixture(t)
	a, other := f.login(t, "enc"), f.login(t, "enc-other")
	public, key := enrollFixtureKey(t, f, a)
	rec, wid := encryptedRecord(t, a, "both")
	details := a.hit(t, "GET", rec, nil).expect(t, 200).object(t)
	if details["media_protection"] != "encrypted_v1" || details["cloud_available"] != false || details["cloud_playable"] != false {
		t.Fatal("new recording lacks explicit encrypted protection/availability")
	}
	a.hit(t, "POST", rec+"/uploads", map[string]any{"request_id": testUUID(), "artifact": "fast", "content_type": "video/mp4", "total_bytes": 20, "sha256": strings.Repeat("0", 64), "manifest": map[string]any{"width": 64, "height": 48, "duration_ms": 2000}}).expect(t, 409)
	d, data, _ := encryptedFixtureArtifact(t, a, wid, rec, "fast", public, key)
	wrong := d
	wrong.AccountID = other.id
	resignEncrypted(t, &wrong, key)
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 400)
	wrong = d
	wrong.WorkspaceID = testUUID()
	resignEncrypted(t, &wrong, key)
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 400)
	wrong = d
	wrong.RecordingID = testUUID()
	resignEncrypted(t, &wrong, key)
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 400)
	wrong = d
	wrong.AEAD = "AES-CBC"
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 400)
	wrong = d
	wrong.Signature = base64.RawURLEncoding.EncodeToString(make([]byte, 64))
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 400)
	wrong = d
	wrong.CiphertextBytes = f.cfg.Media.MaxFileBytes + 1024
	resignEncrypted(t, &wrong, key)
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(wrong)).expect(t, 413)
	other.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 404)
	created := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201)
	id := created.object(t)["id"].(string)
	path := rec + "/uploads/" + id
	if created.header.Get("Location") != path {
		t.Fatal("encrypted receipt did not reuse authoritative upload route")
	}
	if a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"] != id {
		t.Fatal("encrypted retry created another intent")
	}
	changed := d
	changed.PrivateMetadata = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{9}, 40))
	resignEncrypted(t, &changed, key)
	a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(changed)).expect(t, 409)
	p := a.hit(t, "GET", path, nil).expect(t, 200).object(t)
	if p["representation"] != "encrypted_v1" || p["verification"] != "pending" {
		t.Fatal("ciphertext represented as validated video")
	}
	first := data[:1024]
	headers := mediaChunkHeaders(testUUID(), first)
	mediaBinary(t, a.testBrowser, "PUT", path+"/chunks/0", first, headers).expect(t, 204)
	mediaBinary(t, a.testBrowser, "PUT", path+"/chunks/0", first, headers).expect(t, 204)
	altered := append([]byte{}, first...)
	altered[0] ^= 1
	mediaBinary(t, a.testBrowser, "PUT", path+"/chunks/0", altered, mediaChunkHeaders(testUUID(), altered)).expect(t, 409)
	a.hit(t, "POST", path+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 409)
	for off := 1024; off < len(data); off += 1024 {
		part := data[off:min(off+1024, len(data))]
		mediaBinary(t, a.testBrowser, "PUT", path+"/chunks/"+strconv.Itoa(off), part, mediaChunkHeaders(testUUID(), part)).expect(t, 204)
	}
	complete := map[string]any{"request_id": testUUID()}
	a.hit(t, "POST", path+"/complete", complete).expect(t, 202)
	a.hit(t, "POST", path+"/complete", complete).expect(t, 202)
	runtime, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := runtime.Stop(ctx); err != nil {
			t.Error(err)
		}
	})
	mediaWait(t, func() bool { return a.hit(t, "GET", path, nil).expect(t, 200).object(t)["state"] == "ready" })
	details = a.hit(t, "GET", rec, nil).expect(t, 200).object(t)
	if details["cloud_available"] != false || details["cloud_playable"] != false {
		t.Fatal("one encrypted Both output fulfilled the recording")
	}
	delivered := mediaBinary(t, a.testBrowser, "GET", rec+"/media/fast", nil, nil).expect(t, 200)
	if !bytes.Equal(delivered.raw, data) || delivered.header.Get("Content-Type") != encryptedmedia.ContentType || delivered.header.Get("Cache-Control") != "private, no-store" || !strings.HasPrefix(delivered.header.Get("Content-Disposition"), "attachment;") {
		t.Fatal("ciphertext delivery bytes/type/privacy differ")
	}
	if len(mediaBinary(t, a.testBrowser, "HEAD", rec+"/media/fast", nil, nil).expect(t, 200).raw) != 0 {
		t.Fatal("ciphertext HEAD body")
	}
	if !bytes.Equal(mediaBinary(t, a.testBrowser, "GET", rec+"/media/fast", nil, map[string]string{"Range": "bytes=3-19"}).expect(t, 206).raw, data[3:20]) {
		t.Fatal("range did not address ciphertext bytes")
	}
	mediaBinary(t, a.testBrowser, "GET", rec+"/media/fast", nil, map[string]string{"Range": "bytes=999999-"}).expect(t, 416)
	meta := a.hit(t, "GET", rec+"/media/fast/encryption", nil).expect(t, 200).object(t)
	if meta["verification"] != "ciphertext_signature" || a.hit(t, "GET", path, nil).expect(t, 200).object(t)["verification"] != "ciphertext_signature" {
		t.Fatal("server mislabeled verification")
	}
	other.hit(t, "GET", rec+"/media/fast/encryption", nil).expect(t, 404)
	other.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404)
	screenshots, pictures, _ := encryptedFixtureArtifact(t, a, wid, rec, "screenshots", public, key)
	pictureID := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(screenshots)).expect(t, 201).object(t)["id"].(string)
	picturePath := rec + "/uploads/" + pictureID
	uploadEncryptedBytes(t, a, picturePath, pictures)
	a.hit(t, "POST", picturePath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	mediaWait(t, func() bool { return a.hit(t, "GET", rec, nil).expect(t, 200).object(t)["cloud_available"] == true })
	details = a.hit(t, "GET", rec, nil).expect(t, 200).object(t)
	if details["cloud_playable"] != false || details["active_ms"] != float64(2000) || details["status"] != "local_finalized" {
		t.Fatal("ciphertext became server-playable or changed recording time/status")
	}
}

// Break caught: narrowing HTTP checks while public identity/RLS or signer
// revocation still permits another actor, unassigned reviewer, or stale worker.
func TestEncryptedAuthorizationAndRevocation(t *testing.T) {
	f := newEncryptionFixture(t)
	owner, recorder := f.login(t, "enc-owner"), f.login(t, "enc-member")
	reviewer, unassigned, coordinator := f.login(t, "enc-reviewer"), f.login(t, "enc-unassigned"), f.login(t, "enc-coordinator")
	public, key := enrollFixtureKey(t, f, recorder)
	owner.elevate(t, f.issuer)
	wid := owner.hit(t, "POST", "/api/v1/workspaces", map[string]any{"request_id": testUUID(), "name": "Encrypted role boundary", "time_zone": "UTC"}).expect(t, 201).object(t)["id"].(string)
	w := "/api/v1/workspaces/" + wid
	for _, entry := range []struct {
		who  signedIn
		role string
	}{{recorder, "member"}, {reviewer, "reviewer"}, {unassigned, "reviewer"}, {coordinator, "coordinator"}} {
		token := identity.NewToken()
		owner.hit(t, "POST", w+"/invitations", map[string]any{"email": entry.who.email, "role": entry.role, "token": token}).expect(t, 201)
		entry.who.hit(t, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}).expect(t, 200)
	}
	owner.hit(t, "PUT", w+"/reviewer-assignments/"+reviewer.id+"/"+recorder.id, nil).expect(t, 204)
	record := func() string {
		p := w + "/recordings/" + testUUID()
		capture := testUUID()
		recorder.hit(t, "PUT", p+"/capture", map[string]any{"capture_id": capture, "mode": "fast", "max_active_ms": 10000}).expect(t, 201)
		recorder.hit(t, "PUT", p+"/finish", map[string]any{"capture_id": capture, "status": "local_finalized", "active_ms": 2000}).expect(t, 200)
		return p
	}
	create := func(rec string) (string, []byte) {
		d, data, _ := encryptedFixtureArtifact(t, recorder, wid, rec, "fast", public, key)
		id := recorder.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"].(string)
		return rec + "/uploads/" + id, data
	}
	rec := record()
	d, _, _ := encryptedFixtureArtifact(t, recorder, wid, rec, "fast", public, key)
	for _, who := range []signedIn{owner, reviewer, unassigned, coordinator} {
		who.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 404)
	}
	upload, data := create(rec)
	uploadEncryptedBytes(t, recorder, upload, data)
	recorder.hit(t, "POST", upload+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	runtime, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	stopped := false
	t.Cleanup(func() {
		if !stopped {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			runtime.Stop(ctx)
		}
	})
	mediaWait(t, func() bool { return recorder.hit(t, "GET", upload, nil).expect(t, 200).object(t)["state"] == "ready" })
	for _, who := range []signedIn{owner, reviewer} {
		who.hit(t, "GET", rec+"/media/fast/encryption", nil).expect(t, 200)
		who.hit(t, "GET", rec+"/media/fast", nil).expect(t, 200)
	}
	for _, who := range []signedIn{unassigned, coordinator} {
		who.hit(t, "GET", rec+"/media/fast/encryption", nil).expect(t, 404)
		who.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404)
	}
	reviewer.hit(t, "DELETE", rec+"/media/fast", map[string]any{"request_id": testUUID()}).expect(t, 403)
	// Direct restricted-role checks exercise SQL grants independently of HTTP.
	for _, statement := range []string{"SELECT count(*) FROM screen_track.signing_key_challenges", "UPDATE screen_track.media_signing_keys SET revoked_at=clock_timestamp()", "SELECT screen_track.media_operational_action('11111111-1111-4111-8111-111111111111',1,'publish','')"} {
		if _, err = f.worker.Exec(t.Context(), statement); err == nil {
			t.Fatal("worker exceeded its restricted capability")
		}
	}
	if _, err = f.uploads.Pool.Exec(t.Context(), "UPDATE screen_track.recordings SET media_protection='legacy_plaintext'"); err == nil {
		t.Fatal("runtime downgraded encrypted policy")
	}
	uid := upload[strings.LastIndex(upload, "/")+1:]
	for _, actor := range []struct {
		id      string
		visible int
	}{{unassigned.id, 0}, {coordinator.id, 0}, {reviewer.id, 1}, {owner.id, 1}} {
		tx, err := f.uploads.Pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		_, err = tx.Exec(t.Context(), "SELECT set_config('screen_track.actor',$1,true),set_config('screen_track.workspace',$2,true)", actor.id, wid)
		if err != nil {
			tx.Rollback(t.Context())
			t.Fatal(err)
		}
		var count int
		err = tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.media_encryption WHERE upload_id=$1", uid).Scan(&count)
		if err != nil || count != actor.visible {
			tx.Rollback(t.Context())
			t.Fatal("encrypted table RLS visibility", err)
		}
		err = tx.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.media_signer_identity($1)", uid).Scan(&count)
		tx.Rollback(t.Context())
		if err != nil || count != actor.visible {
			t.Fatal("public signer capability expanded visibility", err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Stop(ctx)
	cancel()
	stopped = true
	if err != nil {
		t.Fatal(err)
	}
	queuedRec := record()
	queued, queuedData := create(queuedRec)
	uploadEncryptedBytes(t, recorder, queued, queuedData)
	recorder.hit(t, "POST", queued+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	openRec := record()
	open, openData := create(openRec)
	recorder.hit(t, "DELETE", "/api/v1/me/signing-keys/"+encryptedmedia.KeyID(public), nil).expect(t, 204)
	mediaBinary(t, recorder.testBrowser, "PUT", open+"/chunks/0", openData[:1024], mediaChunkHeaders(testUUID(), openData[:1024])).expect(t, 403)
	recorder.hit(t, "POST", open+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 403)
	recorder.hit(t, "POST", open+"/cancel", map[string]any{"request_id": testUUID()}).expect(t, 204)
	restart, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		restart.Stop(ctx)
	})
	mediaWait(t, func() bool {
		return recorder.hit(t, "GET", queued, nil).expect(t, 200).object(t)["state"] == "rejected"
	})
	if recorder.hit(t, "GET", queued, nil).expect(t, 200).object(t)["rejection_code"] != "signing_key_revoked" {
		t.Fatal("queued revoked signer published or lost rejection reason")
	}
	// Revocation neither erases historical ciphertext nor grants recipient keys.
	if !bytes.Equal(mediaBinary(t, reviewer.testBrowser, "GET", rec+"/media/fast", nil, nil).expect(t, 200).raw, data) {
		t.Fatal("revocation erased historical media")
	}
	owner.hit(t, "DELETE", w+"/members/"+recorder.id, nil).expect(t, 204)
	recorder.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404)
	owner.hit(t, "GET", rec+"/media/fast", nil).expect(t, 200)
	reviewer.hit(t, "GET", rec+"/media/fast", nil).expect(t, 404) // offboarding removes reviewer assignment in the existing contract
	if owner.hit(t, "GET", rec, nil).expect(t, 200).object(t)["active_ms"] != float64(2000) {
		t.Fatal("offboarding or encryption changed accounting")
	}
	deletion := map[string]any{"request_id": testUUID()}
	owner.hit(t, "DELETE", rec+"/media/fast", deletion).expect(t, 204)
	owner.hit(t, "DELETE", rec+"/media/fast", deletion).expect(t, 204)
	mediaWait(t, func() bool {
		var state string
		err := f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", uid).Scan(&state)
		return err == nil && state == "deleted"
	})
	var changed bool
	if err = f.worker.QueryRow(t.Context(), "SELECT screen_track.media_encrypted_action($1,1,'publish','')", uid).Scan(&changed); err != nil || changed {
		t.Fatal("stale encrypted worker resurrected deletion", err)
	}
	owner.hit(t, "GET", rec+"/media/fast/encryption", nil).expect(t, 404)
}

// Break caught: ciphertext transport validation, worker restart and restored-ready
// paths must preserve bytes/generations and never infer client AEAD success.
func TestEncryptedTransportAndRestart(t *testing.T) {
	f := newEncryptionFixture(t)
	a := f.login(t, "enc-lifecycle")
	public, key := enrollFixtureKey(t, f, a)
	rec, wid := encryptedRecord(t, a, "fast")
	bad, data, _ := encryptedFixtureArtifact(t, a, wid, rec, "fast", public, key)
	bad.CiphertextSHA256 = strings.Repeat("0", 64)
	resignEncrypted(t, &bad, key)
	id := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(bad)).expect(t, 201).object(t)["id"].(string)
	path := rec + "/uploads/" + id
	uploadEncryptedBytes(t, a, path, data)
	a.hit(t, "POST", path+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 409)
	if a.hit(t, "GET", path, nil).expect(t, 200).object(t)["state"] != "rejected" {
		t.Fatal("wrong final ciphertext digest accepted")
	}
	// Correctly signed but deliberately invalid AEAD tags remain opaque server claims.
	next, wid2 := encryptedRecord(t, a, "fast")
	d, good, _ := encryptedFixtureArtifact(t, a, wid2, next, "fast", public, key)
	good[len(good)-1] ^= 1
	d.CiphertextSHA256 = mediaHash(good)
	resignEncrypted(t, &d, key)
	accepted := a.hit(t, "POST", next+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"].(string)
	acceptedPath := next + "/uploads/" + accepted
	first := good[:1024]
	mediaBinary(t, a.testBrowser, "PUT", acceptedPath+"/chunks/0", first, mediaChunkHeaders(testUUID(), first)).expect(t, 204)
	a.hit(t, "POST", acceptedPath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 409)
	for off := 1024; off < len(good); off += 1024 {
		part := good[off:min(off+1024, len(good))]
		mediaBinary(t, a.testBrowser, "PUT", acceptedPath+"/chunks/"+strconv.Itoa(off), part, mediaChunkHeaders(testUUID(), part)).expect(t, 204)
	}
	a.hit(t, "POST", acceptedPath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	runtime, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	stopped := false
	t.Cleanup(func() {
		if !stopped {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			runtime.Stop(ctx)
		}
	})
	mediaWait(t, func() bool { return a.hit(t, "GET", acceptedPath, nil).expect(t, 200).object(t)["state"] == "ready" })
	if a.hit(t, "GET", acceptedPath, nil).expect(t, 200).object(t)["verification"] != "ciphertext_signature" {
		t.Fatal("opaque signed invalid tag labeled as AEAD/video verified")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Stop(ctx)
	cancel()
	stopped = true
	if err != nil {
		t.Fatal(err)
	}
	// Simulate lost private object across restart, then restore exact bytes.
	filename := filepath.Join(f.cfg.Media.Root, accepted, "data")
	if err = os.Remove(filename); err != nil {
		t.Fatal(err)
	}
	restarted, err := media.NewService(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	mediaWait(t, func() bool {
		if err := restarted.Reconcile(t.Context()); err != nil {
			t.Fatal(err)
		}
		var state string
		_ = f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", accepted).Scan(&state)
		return state == "unavailable"
	})
	a.hit(t, "GET", next+"/media/fast", nil).expect(t, 503)
	// Historical recovery is permitted after explicit signing-key revocation.
	a.hit(t, "DELETE", "/api/v1/me/signing-keys/"+encryptedmedia.KeyID(public), nil).expect(t, 204)
	if err = os.WriteFile(filename, good, 0400); err != nil {
		t.Fatal(err)
	}
	mediaWait(t, func() bool {
		if err := restarted.Reconcile(t.Context()); err != nil {
			t.Fatal(err)
		}
		var state string
		_ = f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", accepted).Scan(&state)
		return state == "ready"
	})
	if !bytes.Equal(mediaBinary(t, a.testBrowser, "GET", next+"/media/fast", nil, nil).expect(t, 200).raw, good) {
		t.Fatal("restart recovery altered ciphertext")
	}
	// Cancel queued work before a restarted worker can publish it.
	public2, key2 := enrollFixtureKey(t, f, a)
	cancelRec, wid3 := encryptedRecord(t, a, "fast")
	cd, cb, _ := encryptedFixtureArtifact(t, a, wid3, cancelRec, "fast", public2, key2)
	cancelled := a.hit(t, "POST", cancelRec+"/encrypted-uploads", encryptedIntent(cd)).expect(t, 201).object(t)["id"].(string)
	cancelPath := cancelRec + "/uploads/" + cancelled
	uploadEncryptedBytes(t, a, cancelPath, cb)
	a.hit(t, "POST", cancelPath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	cancelBody := map[string]any{"request_id": testUUID()}
	a.hit(t, "POST", cancelPath+"/cancel", cancelBody).expect(t, 204)
	a.hit(t, "POST", cancelPath+"/cancel", cancelBody).expect(t, 204)
	worker, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		worker.Stop(ctx)
	}()
	mediaWait(t, func() bool {
		var stage, stored int64
		err := f.admin.QueryRow(t.Context(), "SELECT staging_reserved_bytes,storage_reserved_bytes FROM screen_track.media_uploads WHERE id=$1", cancelled).Scan(&stage, &stored)
		return err == nil && stage == 0 && stored == 0
	})
	a.hit(t, "GET", cancelRec+"/media/fast", nil).expect(t, 404)
	var changed bool
	if err = f.worker.QueryRow(t.Context(), "SELECT screen_track.media_encrypted_action($1,1,'publish','')", cancelled).Scan(&changed); err != nil || changed {
		t.Fatal("cancelled generation published", err)
	}
	if a.hit(t, "GET", next, nil).expect(t, 200).object(t)["active_ms"] != float64(2000) {
		t.Fatal("restart recharged usage")
	}
}

func TestSigningChallengeBounds(t *testing.T) {
	f := newEncryptionFixture(t)
	a := f.login(t, "enc-bound")
	a.elevate(t, f.issuer)
	public, _, _ := ed25519.GenerateKey(rand.Reader)
	for i := 0; i < 5; i++ {
		a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(public)}).expect(t, 201)
	}
	a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(public)}).expect(t, 429)
	a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": map[string]any{"kty": "OKP", "crv": "Ed25519", "x": strings.Repeat("a", 40000)}}).expect(t, 413)
}

// Real network body pause crosses the DB/filesystem boundary; deletion must
// fence the acknowledgement. A previously opened authorized download may finish.
func TestEncryptedGenerationAndOpenDownload(t *testing.T) {
	f := newEncryptionFixture(t)
	a := f.login(t, "enc-race")
	public, key := enrollFixtureKey(t, f, a)
	rec, wid := encryptedRecord(t, a, "fast")
	d, data, _ := encryptedFixtureArtifact(t, a, wid, rec, "fast", public, key)
	id := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"].(string)
	path := rec + "/uploads/" + id
	read, write := io.Pipe()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	defer read.Close()
	defer write.Close()
	req, err := http.NewRequestWithContext(ctx, "PUT", a.base+path+"/chunks/0", read)
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = 1024
	req.Header.Set("Origin", testOrigin)
	for k, v := range mediaChunkHeaders(testUUID(), data[:1024]) {
		req.Header.Set(k, v)
	}
	type result struct {
		status int
		err    error
	}
	done := make(chan result, 1)
	go func() {
		response, err := a.client.Do(req)
		if err != nil {
			done <- result{err: err}
			return
		}
		defer response.Body.Close()
		_, err = io.Copy(io.Discard, response.Body)
		done <- result{response.StatusCode, err}
	}()
	if _, err = write.Write(data[:512]); err != nil {
		t.Fatal(err)
	}
	mediaWait(t, func() bool {
		var count int
		err := f.admin.QueryRow(t.Context(), "SELECT count(*) FROM screen_track.media_chunks WHERE upload_id=$1 AND NOT committed", id).Scan(&count)
		return err == nil && count == 1
	})
	deletion := map[string]any{"request_id": testUUID()}
	a.hit(t, "DELETE", rec+"/media/fast", deletion).expect(t, 204)
	if _, err = write.Write(data[512:1024]); err != nil {
		t.Fatal(err)
	}
	write.Close()
	select {
	case reply := <-done:
		if reply.err != nil || reply.status != 409 {
			t.Fatal("stale chunk acknowledgement", reply.status, reply.err)
		}
	case <-ctx.Done():
		t.Fatal("paused chunk did not finish")
	}
	var state string
	var received, generation int64
	if err = f.admin.QueryRow(t.Context(), "SELECT state,received_bytes,generation FROM screen_track.media_uploads WHERE id=$1", id).Scan(&state, &received, &generation); err != nil || state != "deleting" || received != 0 || generation != 2 {
		t.Fatal("deletion did not fence ciphertext write", err)
	}
	logger := slog.New(slog.NewJSONHandler(io.Discard, nil))
	runtime, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, logger)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		runtime.Stop(ctx)
	}()
	mediaWait(t, func() bool {
		var state string
		err := f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", id).Scan(&state)
		return err == nil && state == "deleted"
	})
	// Publish a second independent ciphertext artifact for open-descriptor semantics.
	next, workspace := encryptedRecord(t, a, "fast")
	other, body, _ := encryptedFixtureArtifact(t, a, workspace, next, "fast", public, key)
	openedID := a.hit(t, "POST", next+"/encrypted-uploads", encryptedIntent(other)).expect(t, 201).object(t)["id"].(string)
	openedPath := next + "/uploads/" + openedID
	uploadEncryptedBytes(t, a, openedPath, body)
	a.hit(t, "POST", openedPath+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	mediaWait(t, func() bool { return a.hit(t, "GET", openedPath, nil).expect(t, 200).object(t)["state"] == "ready" })
	gate := newMediaDownloadGate()
	released := false
	defer func() {
		if !released {
			close(gate.release)
		}
	}()
	download, err := http.NewRequest("GET", a.base+next+"/media/fast", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, cookie := range a.client.Jar.Cookies(download.URL) {
		download.AddCookie(cookie)
	}
	downloadDone := make(chan struct{})
	go func() { f.api.Config.Handler.ServeHTTP(gate, download); close(downloadDone) }()
	select {
	case <-gate.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("authorized ciphertext download did not open")
	}
	a.hit(t, "DELETE", next+"/media/fast", map[string]any{"request_id": testUUID()}).expect(t, 204)
	mediaWait(t, func() bool {
		var state string
		err := f.admin.QueryRow(t.Context(), "SELECT state FROM screen_track.media_uploads WHERE id=$1", openedID).Scan(&state)
		return err == nil && state == "deleted"
	})
	close(gate.release)
	released = true
	select {
	case <-downloadDone:
	case <-time.After(5 * time.Second):
		t.Fatal("opened ciphertext download did not finish")
	}
	if gate.Code != 200 || !bytes.Equal(gate.Body.Bytes(), body) {
		t.Fatal("deletion truncated an already-open authorized ciphertext download")
	}
	a.hit(t, "GET", next+"/media/fast", nil).expect(t, 404)
	if a.hit(t, "GET", next, nil).expect(t, 200).object(t)["active_ms"] != float64(2000) {
		t.Fatal("deletion refunded or recharged time")
	}
}

func (f *encryptionFixture) cleanup(t *testing.T) {
	t.Helper()
	if len(f.actors) == 0 {
		return
	}
	actors := make([]string, 0, len(f.actors))
	for id := range f.actors {
		actors = append(actors, id)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	rows, err := f.admin.Query(ctx, `SELECT u.workspace_id::text,u.recording_id::text,u.artifact,w.owner_id::text
 FROM screen_track.media_uploads u JOIN screen_track.workspaces w ON w.id=u.workspace_id
 WHERE u.account_id::text=ANY($1::text[]) AND u.state NOT IN('deleting','deleted')
 ORDER BY u.created_at`, actors)
	if err != nil {
		t.Error("encrypted fixture cleanup inventory")
		return
	}
	type item struct{ workspace, recording, artifact, owner string }
	var items []item
	for rows.Next() {
		var v item
		if err = rows.Scan(&v.workspace, &v.recording, &v.artifact, &v.owner); err != nil {
			break
		}
		items = append(items, v)
	}
	rows.Close()
	if err != nil {
		t.Error("encrypted fixture cleanup inventory")
		return
	}
	for _, v := range items {
		owner, ok := f.actors[v.owner]
		if !ok {
			t.Error("fixture lacks its authorized workspace owner")
			return
		}
		owner.elevate(t, f.issuer)
		reply, err := owner.request("DELETE", "/api/v1/workspaces/"+v.workspace+"/recordings/"+v.recording+"/media/"+v.artifact, testOrigin, map[string]any{"request_id": testUUID()})
		if err != nil || (reply.status != 204 && reply.status != 409) {
			t.Error("encrypted fixture authorized deletion failed")
			return
		}
	}
	// Ordinary owner deletion + real River cleanup releases global reservations;
	// no table deletion, counter reset, rate-limit reset or production limit change.
	var alreadyHeld int64
	if err = f.admin.QueryRow(ctx, "SELECT coalesce(sum(staging_reserved_bytes+storage_reserved_bytes),0) FROM screen_track.media_uploads WHERE account_id::text=ANY($1::text[])", actors).Scan(&alreadyHeld); err != nil {
		t.Error("encrypted fixture reservation inventory")
		return
	}
	if alreadyHeld == 0 {
		return
	}
	runtime, err := media.StartWorker(ctx, f.cfg.Media, f.worker, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	if err != nil {
		t.Error("encrypted fixture cleanup worker")
		return
	}
	defer func() {
		stop, done := context.WithTimeout(context.Background(), 10*time.Second)
		defer done()
		if runtime.Stop(stop) != nil {
			t.Error("encrypted fixture cleanup shutdown")
		}
	}()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		var held int64
		if err = f.admin.QueryRow(ctx, "SELECT coalesce(sum(staging_reserved_bytes+storage_reserved_bytes),0) FROM screen_track.media_uploads WHERE account_id::text=ANY($1::text[])", actors).Scan(&held); err != nil {
			t.Error("encrypted fixture reservation check")
			return
		}
		if held == 0 {
			return
		}
		select {
		case <-tick.C:
		case <-ctx.Done():
			t.Error("encrypted fixture cleanup did not release reserved capacity")
			return
		}
	}
}

func TestSigningKeyLimitAndExplicitReplacement(t *testing.T) {
	f := newEncryptionFixture(t)
	a := f.login(t, "enc-key-limit")
	a.elevate(t, f.issuer)
	first := ""
	for i := 0; i < 16; i++ {
		pub, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		challenge := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)}).expect(t, 201).object(t)
		a.hit(t, "POST", "/api/v1/me/signing-keys", challengeProof(t, challenge, key)).expect(t, 201)
		if i == 0 {
			first = challenge["key_id"].(string)
		}
	}
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	challenge := a.hit(t, "POST", "/api/v1/me/signing-key-challenges", map[string]any{"request_id": testUUID(), "public_key": signingJWK(pub)}).expect(t, 201).object(t)
	proof := challengeProof(t, challenge, key)
	a.hit(t, "POST", "/api/v1/me/signing-keys", proof).expect(t, 409)
	if _, err := f.uploads.Pool.Exec(t.Context(), "UPDATE screen_track.media_signing_keys SET public_key=decode('00','hex')"); err == nil {
		t.Fatal("runtime silently replaced trusted public key")
	}
	a.hit(t, "DELETE", "/api/v1/me/signing-keys/"+first, nil).expect(t, 204)
	a.hit(t, "POST", "/api/v1/me/signing-keys", proof).expect(t, 201)
	items := a.hit(t, "GET", "/api/v1/me/signing-keys", nil).expect(t, 200).object(t)["items"].([]any)
	if len(items) != 17 {
		t.Fatal("replacement erased key history")
	}
}

func TestEncryptedRestoreRequiresDescriptor(t *testing.T) {
	f := newEncryptionFixture(t)
	a := f.login(t, "enc-descriptor")
	public, key := enrollFixtureKey(t, f, a)
	rec, wid := encryptedRecord(t, a, "fast")
	d, data, _ := encryptedFixtureArtifact(t, a, wid, rec, "fast", public, key)
	id := a.hit(t, "POST", rec+"/encrypted-uploads", encryptedIntent(d)).expect(t, 201).object(t)["id"].(string)
	path := rec + "/uploads/" + id
	uploadEncryptedBytes(t, a, path, data)
	a.hit(t, "POST", path+"/complete", map[string]any{"request_id": testUUID()}).expect(t, 202)
	runtime, err := media.StartWorker(t.Context(), f.cfg.Media, f.worker, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	mediaWait(t, func() bool { return a.hit(t, "GET", path, nil).expect(t, 200).object(t)["state"] == "ready" })
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	err = runtime.Stop(stop)
	cancel()
	if err != nil {
		t.Fatal(err)
	}
	// Isolated owner corruption fixture, not a capability exposed to API/worker.
	if _, err = f.admin.Exec(t.Context(), "DELETE FROM screen_track.media_encryption WHERE upload_id=$1", id); err != nil {
		t.Fatal(err)
	}
	var changed bool
	if err = f.worker.QueryRow(t.Context(), "SELECT screen_track.media_encrypted_action($1,1,'unavailable','')", id).Scan(&changed); err != nil || !changed {
		t.Fatal("unavailable fixture", err)
	}
	if err = f.worker.QueryRow(t.Context(), "SELECT screen_track.media_encrypted_action($1,1,'restore_ready','')", id).Scan(&changed); err != nil || changed {
		t.Fatal("missing descriptor restored encrypted availability", err)
	}
}
