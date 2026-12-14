package httpapi

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/identity"
	"github.com/jackc/pgx/v5/pgtype"
)

const testClientID = "screen-track-integration"
const testClientSecret = "integration-client-secret"
const testOrigin = "http://localhost:5173"
const testACR = "urn:screen-track:integration:mfa"

type testOffer struct {
	claims    map[string]any
	challenge string
}
type testIssuer struct {
	key    *rsa.PrivateKey
	server *httptest.Server
	mu     sync.Mutex
	offers map[string]testOffer
}

func newTestIssuer(t *testing.T) *testIssuer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	p := &testIssuer{key: key, offers: make(map[string]testOffer)}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		issuerURL := p.server.URL
		writeTestJSON(w, map[string]any{
			"issuer": issuerURL, "authorization_endpoint": issuerURL + "/authorize",
			"token_endpoint": issuerURL + "/token", "jwks_uri": issuerURL + "/keys",
			"id_token_signing_alg_values_supported": []string{"RS256"},
			"code_challenge_methods_supported":      []string{"S256"},
		})
	})
	mux.HandleFunc("GET /keys", func(w http.ResponseWriter, _ *http.Request) {
		writeTestJSON(w, map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "integration-key", "alg": "RS256", "use": "sig",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": "AQAB",
		}}})
	})
	mux.HandleFunc("POST /token", p.exchange)
	p.server = httptest.NewServer(mux)
	t.Cleanup(p.server.Close)
	return p
}
func writeTestJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}
func (p *testIssuer) exchange(w http.ResponseWriter, r *http.Request) {
	clientID, secret, ok := r.BasicAuth()
	if !ok || clientID != testClientID || secret != testClientSecret || r.ParseForm() != nil ||
		r.Form.Get("grant_type") != "authorization_code" || r.Form.Get("redirect_uri") != testOrigin+identity.CallbackPath {
		http.Error(w, "invalid client or form", http.StatusBadRequest)
		return
	}
	code := r.Form.Get("code")
	p.mu.Lock()
	offer, ok := p.offers[code]
	delete(p.offers, code)
	p.mu.Unlock()
	challenge := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
	if !ok || base64.RawURLEncoding.EncodeToString(challenge[:]) != offer.challenge {
		http.Error(w, "invalid or replayed authorization code", http.StatusBadRequest)
		return
	}
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"integration-key","typ":"JWT"}`))
	raw, _ := json.Marshal(offer.claims)
	payload := header + "." + base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(payload))
	signature, err := rsa.SignPKCS1v15(rand.Reader, p.key, crypto.SHA256, sum[:])
	if err != nil {
		http.Error(w, "unable to sign test token", http.StatusInternalServerError)
		return
	}
	writeTestJSON(w, map[string]any{
		"token_type": "Bearer", "access_token": "integration", "expires_in": 600,
		"id_token": payload + "." + base64.RawURLEncoding.EncodeToString(signature),
	})
}
func (p *testIssuer) authorize(t *testing.T, authorizationURL, subject, email string, overrides map[string]any) string {
	t.Helper()
	location, err := url.Parse(authorizationURL)
	if err != nil || location == nil || location.Host != strings.TrimPrefix(p.server.URL, "http://") {
		t.Fatalf("invalid authorization URL: %v", err)
	}
	query := location.Query()
	if query.Get("code_challenge_method") != "S256" || query.Get("client_id") != testClientID ||
		query.Get("redirect_uri") != testOrigin+identity.CallbackPath || len(query.Get("nonce")) != 43 {
		t.Fatalf("OIDC authorization omitted required fields: %v", query)
	}
	now := time.Now()
	claims := map[string]any{
		"iss": p.server.URL, "aud": testClientID, "sub": subject, "email": email,
		"name": subject, "sid": "test-session-" + subject, "email_verified": true, "nonce": query.Get("nonce"),
		"iat": now.Unix(), "exp": now.Add(time.Minute).Unix(), "auth_time": now.Unix(),
	}
	if query.Get("acr_values") == testACR {
		if query.Get("max_age") != "0" || query.Get("prompt") != "login" || !strings.Contains(query.Get("claims"), testACR) {
			t.Fatal("step-up must request fresh authentication and the configured assurance")
		}
		claims["acr"] = testACR
	}
	for k, v := range overrides {
		claims[k] = v
	}
	code := identity.NewToken()
	p.mu.Lock()
	p.offers[code] = testOffer{claims, query.Get("code_challenge")}
	p.mu.Unlock()
	return identity.CallbackPath + "?" + (url.Values{"code": {code}, "state": {query.Get("state")}}).Encode()
}
func testUUID() string {
	var buf [16]byte
	rand.Read(buf[:])
	buf[6] = buf[6]&0x0f | 0x40
	buf[8] = buf[8]&0x3f | 0x80
	return (pgtype.UUID{Bytes: buf, Valid: true}).String()
}

type testReply struct {
	status int
	header http.Header
	raw    []byte
}

func (r testReply) object(t *testing.T) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(r.raw, &out); err != nil {
		t.Fatalf("invalid JSON response: %v, %s", err, r.raw)
	}
	return out
}
func (r testReply) expect(t *testing.T, status int) testReply {
	t.Helper()
	if r.status != status {
		t.Fatalf("HTTP %d wanted %d: %s", r.status, status, r.raw)
	}
	return r
}

type testBrowser struct {
	base   string
	client *http.Client
}

func makeBrowser(t *testing.T, base string) testBrowser {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return testBrowser{base: base, client: &http.Client{
		Timeout: 10 * time.Second, Jar: jar,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}}
}
func (b testBrowser) request(method, path, origin string, body map[string]any) (testReply, error) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return testReply{}, err
		}
		reader = strings.NewReader(string(raw))
	}
	req, err := http.NewRequest(method, b.base+path, reader)
	if err != nil {
		return testReply{}, err
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := b.client.Do(req)
	if err != nil {
		return testReply{}, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	return testReply{res.StatusCode, res.Header, raw}, err
}
func (b testBrowser) hit(t *testing.T, method, path string, body map[string]any) testReply {
	t.Helper()
	reply, err := b.request(method, path, testOrigin, body)
	if err != nil {
		t.Fatal(err)
	}
	return reply
}

type signedIn struct {
	testBrowser
	id      string
	subject string
	email   string
}

func (b testBrowser) login(t *testing.T, p *testIssuer, subject, email string) signedIn {
	t.Helper()
	start := b.hit(t, "GET", "/api/v1/auth/login", nil).expect(t, 303)
	path := p.authorize(t, start.header.Get("Location"), subject, email, nil)
	b.hit(t, "GET", path, nil).expect(t, 303)
	b.hit(t, "GET", path, nil).expect(t, 401)
	profile := b.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)
	return signedIn{testBrowser: b, id: profile["id"].(string), subject: subject, email: email}
}
func (b signedIn) elevate(t *testing.T, p *testIssuer) {
	t.Helper()
	start := b.hit(t, "POST", "/api/v1/auth/step-up", nil).expect(t, 200).object(t)
	path := p.authorize(t, start["authorization_url"].(string), b.subject, b.email, nil)
	b.hit(t, "GET", path, nil).expect(t, 303)
	me := b.hit(t, "GET", "/api/v1/me", nil).expect(t, 200).object(t)
	if me["elevated"] != true {
		t.Fatal("the rotated application session lacks elevation")
	}
}
func (b testBrowser) session() string {
	target, _ := url.Parse(b.base)
	for _, item := range b.client.Jar.Cookies(target) {
		if item.Name == "screen_track_session" {
			return item.Value
		}
	}
	return ""
}
