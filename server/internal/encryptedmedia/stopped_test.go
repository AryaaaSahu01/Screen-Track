package encryptedmedia

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

func TestStoppedAdmissionGolden(t *testing.T) {
	var v struct {
		Claim      StoppedClaim `json:"claim"`
		PublicKey  PublicKey    `json:"public_key"`
		Transcript string       `json:"transcript_hex"`
		Signature  string       `json:"signature"`
	}
	raw, err := os.ReadFile("testdata/stopped-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	b, err := v.Claim.SigningBytes()
	if err != nil || hex.EncodeToString(b) != v.Transcript {
		t.Fatal("browser/Go transcript differs", err)
	}
	pub, err := v.PublicKey.Bytes()
	if err != nil || v.Claim.Verify(pub, v.Signature) != nil {
		t.Fatal("public golden signature rejected", err)
	}
	v.Claim.ActiveMS--
	if v.Claim.Verify(pub, v.Signature) == nil {
		t.Fatal("altered claim accepted")
	}
}

func TestStoppedAdmissionContext(t *testing.T) {
	c := StoppedClaim{Version: 1, AccountID: "11111111-1111-4111-8111-111111111111", WorkspaceID: "22222222-2222-4222-8222-222222222222", RecordingID: "33333333-3333-4333-8333-333333333333", RequestID: "44444444-4444-4444-8444-444444444444", Mode: "both", ActiveMS: 60000, ClientStartedMS: 1893456000000, ClientStoppedMS: 1893456060000, SigningKeyID: "0000000000000000000000000000000000000000000000000000000000000000"}
	one, err := c.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	c.RecordingID = "55555555-5555-4555-8555-555555555555"
	two, err := c.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	if string(one) == string(two) {
		t.Fatal("recording substitution not bound")
	}
}
