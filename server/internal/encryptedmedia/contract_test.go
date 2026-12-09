package encryptedmedia

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type vector struct {
	PublicKey            PublicKey  `json:"public_key"`
	Descriptor           Descriptor `json:"descriptor"`
	ContextHex           string     `json:"context_hex"`
	SignatureBytesHex    string     `json:"signature_bytes_hex"`
	Ciphertext           string     `json:"ciphertext"`
	PlaintextHex         string     `json:"plaintext_hex"`
	MetadataPlaintextHex string     `json:"metadata_plaintext_hex"`
	KeyHex               string     `json:"public_test_content_key_hex"`
	SeedHex              string     `json:"public_test_signing_seed_hex"`
	Enrollment           struct {
		ID        string `json:"id"`
		AccountID string `json:"account_id"`
		KeyID     string `json:"key_id"`
		Nonce     string `json:"nonce"`
		Expires   int64  `json:"expires_unix_seconds"`
		Signature string `json:"signature"`
	} `json:"enrollment"`
	EnrollmentBytesHex string `json:"enrollment_bytes_hex"`
}

func loadVector(t *testing.T) vector {
	t.Helper()
	raw, err := os.ReadFile("testdata/v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vector
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}
func unhex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Independent fixed WebCrypto golden bytes catch transcript byte order,
// domain separators and Go/JS crypto interoperability, not mirrored builders.
func TestGoldenContractAndClientDecryption(t *testing.T) {
	v := loadVector(t)
	d := v.Descriptor
	pub, err := v.PublicKey.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	ctx, err := d.Context()
	if err != nil || hex.EncodeToString(ctx) != v.ContextHex {
		t.Fatal("context golden mismatch", err)
	}
	msg, err := d.SigningBytes()
	if err != nil || hex.EncodeToString(msg) != v.SignatureBytesHex {
		t.Fatal("signature golden mismatch", err)
	}
	if err = d.Verify(pub); err != nil {
		t.Fatal("WebCrypto signature rejected", err)
	}
	nonce, _ := Decode(v.Enrollment.Nonce, 32, 32)
	enrollment, err := EnrollmentBytes(v.Enrollment.ID, v.Enrollment.AccountID, v.Enrollment.KeyID, pub, nonce, v.Enrollment.Expires)
	if err != nil || hex.EncodeToString(enrollment) != v.EnrollmentBytesHex {
		t.Fatal("enrollment golden mismatch", err)
	}
	sig, _ := Decode(v.Enrollment.Signature, 64, 64)
	if !ed25519.Verify(pub, enrollment, sig) {
		t.Fatal("enrollment golden signature")
	}
	// Client-only AEAD checks use a deliberately PUBLIC synthetic key, not a
	// server validation path. Production code never accepts this key.
	block, _ := aes.NewCipher(unhex(t, v.KeyHex))
	gcm, _ := cipher.NewGCM(block)
	ciphertext, _ := Decode(v.Ciphertext, 17, 1048592)
	prefix, _ := Decode(d.NoncePrefix, 8, 8)
	iv := append(append([]byte{}, prefix...), 0, 0, 0, 1)
	aad := append([]byte("Screen-Track media segment v1\x00"), ctx...)
	aad = binary.BigEndian.AppendUint32(aad, 1)
	aad = binary.BigEndian.AppendUint32(aad, uint32(len(ciphertext)-16))
	plain, err := gcm.Open(nil, iv, ciphertext, aad)
	if err != nil || !bytes.Equal(plain, unhex(t, v.PlaintextHex)) {
		t.Fatal("Go client cannot decrypt WebCrypto vector", err)
	}
	ciphertext[0] ^= 1
	if _, err = gcm.Open(nil, iv, ciphertext, aad); err == nil {
		t.Fatal("client accepted altered ciphertext")
	}
	meta, _ := Decode(d.PrivateMetadata, 17, 8192)
	iv[11] = 0
	private, err := gcm.Open(nil, iv, meta, append([]byte("Screen-Track private metadata v1\x00"), ctx...))
	if err != nil || !bytes.Equal(private, unhex(t, v.MetadataPlaintextHex)) {
		t.Fatal("private metadata golden mismatch", err)
	}
}
func TestRejectAlteredBoundClaims(t *testing.T) {
	v := loadVector(t)
	pub, _ := v.PublicKey.Bytes()
	cases := map[string]func(*Descriptor){
		"version": func(d *Descriptor) { d.Version = 2 }, "algorithm": func(d *Descriptor) { d.AEAD = "AES-CBC" }, "signature algorithm": func(d *Descriptor) { d.SignatureAlgorithm = "RSA" },
		"account": func(d *Descriptor) { d.AccountID = "ffffffff-ffff-4fff-8fff-ffffffffffff" }, "workspace": func(d *Descriptor) { d.WorkspaceID = "ffffffff-ffff-4fff-8fff-ffffffffffff" },
		"recording": func(d *Descriptor) { d.RecordingID = "ffffffff-ffff-4fff-8fff-ffffffffffff" }, "artifact id": func(d *Descriptor) { d.ArtifactID = "ffffffff-ffff-4fff-8fff-ffffffffffff" },
		"artifact kind": func(d *Descriptor) { d.Artifact = "screenshots" }, "generation": func(d *Descriptor) { d.Generation = 2 }, "key id": func(d *Descriptor) { d.SigningKeyID = strings.Repeat("a", 64) },
		"ciphertext length": func(d *Descriptor) { d.CiphertextBytes++ }, "digest": func(d *Descriptor) { d.CiphertextSHA256 = strings.Repeat("0", 64) }, "segment bytes": func(d *Descriptor) { d.SegmentBytes = 512 },
		"nonce": func(d *Descriptor) { d.NoncePrefix = base64.RawURLEncoding.EncodeToString(make([]byte, 8)) }, "metadata": func(d *Descriptor) { d.PrivateMetadata = base64.RawURLEncoding.EncodeToString(make([]byte, 40)) },
		"envelope": func(d *Descriptor) { d.KeyEnvelopes[0].WrappingKeyID = strings.Repeat("b", 64) }, "forgery": func(d *Descriptor) { d.Signature = base64.RawURLEncoding.EncodeToString(make([]byte, 64)) },
	}
	for name, alter := range cases {
		t.Run(name, func(t *testing.T) {
			d := v.Descriptor
			d.KeyEnvelopes = append([]Envelope{}, d.KeyEnvelopes...)
			alter(&d)
			if d.Verify(pub) == nil {
				t.Fatal("altered claim verified")
			}
		})
	}
	for _, size := range []int64{0, 16, 1048593, 1048608, 1<<30 + 1} {
		d := v.Descriptor
		d.CiphertextBytes = size
		if _, err := d.Context(); err == nil {
			t.Fatalf("invalid framing accepted: %d", size)
		}
	}
	for _, s := range []string{"AA==", "AA\n", "AB", "a", "_"} {
		if _, err := Decode(s, 1, 2); err == nil {
			t.Fatal("noncanonical base64 accepted")
		}
	}
	raw, _ := json.Marshal(v.Descriptor)
	raw = append(raw[:len(raw)-1], []byte(",\"private_key\":\"forbidden\"}")...)
	if _, err := Parse(raw); err == nil {
		t.Fatal("private/unknown field accepted")
	}
	if _, err := Parse(bytes.Repeat([]byte{'x'}, 24577)); err == nil {
		t.Fatal("oversized descriptor parsed")
	}
}
func TestPublicClaimDoesNotValidateAEAD(t *testing.T) {
	v := loadVector(t)
	d := v.Descriptor
	pub, _ := v.PublicKey.Bytes()
	meta, _ := Decode(d.PrivateMetadata, 17, 8192)
	meta[len(meta)-1] ^= 1
	d.PrivateMetadata = base64.RawURLEncoding.EncodeToString(meta)
	msg, err := d.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	key := ed25519.NewKeyFromSeed(unhex(t, v.SeedHex))
	d.Signature = base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, msg))
	if err = d.Verify(pub); err != nil {
		t.Fatal("signed opaque metadata should pass public claim verification", err)
	}
	// The recipient rejects its tag: a successful server check is not AEAD proof.
	block, _ := aes.NewCipher(unhex(t, v.KeyHex))
	gcm, _ := cipher.NewGCM(block)
	prefix, _ := Decode(d.NoncePrefix, 8, 8)
	ctx, _ := d.Context()
	if _, err = gcm.Open(nil, append(prefix, 0, 0, 0, 0), meta, append([]byte("Screen-Track private metadata v1\x00"), ctx...)); err == nil {
		t.Fatal("recipient accepted altered tag")
	}
}

func TestRejectWeakSigningPublicKeys(t *testing.T) {
	raw, err := os.ReadFile("testdata/weak-public-keys.json")
	if err != nil {
		t.Fatal(err)
	}
	raw = bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf}) // Windows UTF8 fixture export
	var fixture struct{ Keys []string }
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Keys) < 8 {
		t.Fatal("missing independent small-order cases")
	}
	for _, s := range fixture.Keys {
		t.Run(s[:8], func(t *testing.T) {
			pub := unhex(t, s)
			if _, err := JWK(pub).Bytes(); err == nil {
				t.Fatal("small-order public key accepted without a meaningful possession proof")
			}
		})
	}
}
