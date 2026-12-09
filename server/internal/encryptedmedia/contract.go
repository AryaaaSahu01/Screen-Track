// Package encryptedmedia verifies public encrypted-media claims. It never
// encrypts/decrypts media or accepts client private/content/wrapping keys.
package encryptedmedia

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
)

const SegmentBytes = 1 << 20
const ContentType = "application/vnd.screen-track.encrypted"

var ErrContract = errors.New("invalid encrypted media contract")

type PublicKey struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
}
type Envelope struct {
	Version       int    `json:"version"`
	Algorithm     string `json:"algorithm"`
	WrappingKeyID string `json:"wrapping_key_id"`
	Nonce         string `json:"nonce"`
	Ciphertext    string `json:"ciphertext"`
}
type Descriptor struct {
	Version            int        `json:"format_version"`
	AEAD               string     `json:"aead"`
	SignatureAlgorithm string     `json:"signature_algorithm"`
	AccountID          string     `json:"account_id"`
	WorkspaceID        string     `json:"workspace_id"`
	RecordingID        string     `json:"recording_id"`
	ArtifactID         string     `json:"artifact_id"`
	Artifact           string     `json:"artifact"`
	Generation         int64      `json:"generation"`
	SigningKeyID       string     `json:"signing_key_id"`
	CiphertextBytes    int64      `json:"ciphertext_bytes"`
	CiphertextSHA256   string     `json:"ciphertext_sha256"`
	SegmentBytes       int32      `json:"segment_bytes"`
	NoncePrefix        string     `json:"nonce_prefix"`
	PrivateMetadata    string     `json:"private_metadata"`
	KeyEnvelopes       []Envelope `json:"key_envelopes"`
	Signature          string     `json:"signature"`
}

func Decode(s string, minBytes, maxBytes int) ([]byte, error) {
	if len(s) > base64.RawURLEncoding.EncodedLen(maxBytes) {
		return nil, ErrContract
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil || len(b) < minBytes || len(b) > maxBytes || base64.RawURLEncoding.EncodeToString(b) != s {
		return nil, ErrContract
	}
	return b, nil
}
func Digest(s string) ([]byte, error) {
	if len(s) != 64 || strings.ToLower(s) != s {
		return nil, ErrContract
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return nil, ErrContract
	}
	return b, nil
}
func KeyID(public []byte) string { h := sha256.Sum256(public); return hex.EncodeToString(h[:]) }
func JWK(public []byte) PublicKey {
	return PublicKey{"OKP", "Ed25519", base64.RawURLEncoding.EncodeToString(public)}
}
func (p PublicKey) Bytes() ([]byte, error) {
	if p.Kty != "OKP" || p.Crv != "Ed25519" {
		return nil, ErrContract
	}
	b, err := Decode(p.X, ed25519.PublicKeySize, ed25519.PublicKeySize)
	if err != nil {
		return nil, err
	}
	if !validPublicEncoding(b) {
		return nil, ErrContract
	}
	return b, nil
}
func uuid(s string) ([]byte, error) {
	if len(s) != 36 || s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-' || strings.ToLower(s) != s {
		return nil, ErrContract
	}
	b, err := hex.DecodeString(strings.ReplaceAll(s, "-", ""))
	if err != nil || len(b) != 16 {
		return nil, ErrContract
	}
	var nonzero byte
	for _, v := range b {
		nonzero |= v
	}
	if nonzero == 0 {
		return nil, ErrContract
	}
	return b, nil
}
func u32(out []byte, n uint32) []byte { return binary.BigEndian.AppendUint32(out, n) }
func u64(out []byte, n uint64) []byte { return binary.BigEndian.AppendUint64(out, n) }
func EnrollmentBytes(id, account, keyID string, public, nonce []byte, expires int64) ([]byte, error) {
	c, err := uuid(id)
	if err != nil {
		return nil, err
	}
	a, err := uuid(account)
	if err != nil {
		return nil, err
	}
	k, err := Digest(keyID)
	if err != nil || keyID != KeyID(public) || !validPublicEncoding(public) || len(nonce) != 32 || expires <= 0 || expires > 1<<53-1 {
		return nil, ErrContract
	}
	out := append([]byte("Screen-Track signing enrollment v1\x00"), c...)
	out = append(out, a...)
	out = append(out, k...)
	out = append(out, public...)
	out = append(out, nonce...)
	return u64(out, uint64(expires)), nil
}
func (d Descriptor) Context() ([]byte, error) {
	if d.Version != 1 || d.AEAD != "A256GCM" || d.SignatureAlgorithm != "Ed25519" || d.Generation != 1 || d.SegmentBytes != SegmentBytes || d.CiphertextBytes < 17 || d.CiphertextBytes > 1<<30 {
		return nil, ErrContract
	}
	tail := d.CiphertextBytes % (SegmentBytes + 16)
	if tail > 0 && tail <= 16 {
		return nil, ErrContract
	}
	out := []byte("Screen-Track encrypted artifact context v1\x00")
	for _, id := range []string{d.AccountID, d.WorkspaceID, d.RecordingID, d.ArtifactID} {
		b, err := uuid(id)
		if err != nil {
			return nil, err
		}
		out = append(out, b...)
	}
	switch d.Artifact {
	case "fast":
		out = append(out, 1)
	case "screenshots":
		out = append(out, 2)
	default:
		return nil, ErrContract
	}
	out = u64(out, uint64(d.Generation))
	key, err := Digest(d.SigningKeyID)
	if err != nil {
		return nil, err
	}
	out = append(out, key...)
	out = u64(out, uint64(d.CiphertextBytes))
	out = u32(out, uint32(d.SegmentBytes))
	prefix, err := Decode(d.NoncePrefix, 8, 8)
	if err != nil {
		return nil, err
	}
	return append(out, prefix...), nil
}
func (d Descriptor) SigningBytes() ([]byte, error) {
	ctx, err := d.Context()
	if err != nil {
		return nil, err
	}
	digest, err := Digest(d.CiphertextSHA256)
	if err != nil {
		return nil, err
	}
	metadata, err := Decode(d.PrivateMetadata, 17, 8192)
	if err != nil {
		return nil, err
	}
	if d.KeyEnvelopes == nil || len(d.KeyEnvelopes) > 4 {
		return nil, ErrContract
	}
	out := append([]byte("Screen-Track encrypted artifact signature v1\x00"), ctx...)
	out = append(out, digest...)
	out = u32(out, uint32(len(metadata)))
	out = append(out, metadata...)
	out = append(out, byte(len(d.KeyEnvelopes)))
	seen := map[string]bool{}
	for _, e := range d.KeyEnvelopes {
		if e.Version != 1 || e.Algorithm != "A256GCMKW" || seen[e.WrappingKeyID] {
			return nil, ErrContract
		}
		seen[e.WrappingKeyID] = true
		id, err := Digest(e.WrappingKeyID)
		if err != nil {
			return nil, err
		}
		nonce, err := Decode(e.Nonce, 12, 12)
		if err != nil {
			return nil, err
		}
		ciphertext, err := Decode(e.Ciphertext, 48, 48)
		if err != nil {
			return nil, err
		}
		out = append(out, id...)
		out = append(out, nonce...)
		out = append(out, ciphertext...)
	}
	return out, nil
}
func (d Descriptor) Verify(public []byte) error {
	if !validPublicEncoding(public) || KeyID(public) != d.SigningKeyID {
		return ErrContract
	}
	msg, err := d.SigningBytes()
	if err != nil {
		return err
	}
	sig, err := Decode(d.Signature, ed25519.SignatureSize, ed25519.SignatureSize)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(public), msg, sig) {
		return ErrContract
	}
	return nil
}

func Parse(raw []byte) (Descriptor, error) {
	var d Descriptor
	if len(raw) > 24576 {
		return d, ErrContract
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		return d, ErrContract
	}
	var extra any
	if dec.Decode(&extra) != io.EOF {
		return d, ErrContract
	}
	return d, nil
}

// Public encoding admission only; signature/curve verification remains the
// standard library's Ed25519. Five y coordinates cover all eight small-order
// points after removing x's sign bit. Independent C2SP/CCTV vectors cover these
// and noncanonical encodings; see testdata/weak-public-keys.json source/hash.
func validPublicEncoding(public []byte) bool {
	if len(public) != ed25519.PublicKeySize {
		return false
	}
	var y [32]byte
	copy(y[:], public)
	y[31] &= 0x7f
	less := false
	for i := 31; i >= 0; i-- {
		prime := byte(0xff)
		if i == 31 {
			prime = 0x7f
		}
		if i == 0 {
			prime = 0xed
		}
		if y[i] < prime {
			less = true
			break
		}
		if y[i] > prime {
			return false
		}
	}
	if !less {
		return false
	}
	switch hex.EncodeToString(y[:]) {
	case "0000000000000000000000000000000000000000000000000000000000000000",
		"0100000000000000000000000000000000000000000000000000000000000000",
		"ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
		"26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
		"c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a":
		return false
	}
	return true
}
