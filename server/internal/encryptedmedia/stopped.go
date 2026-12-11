package encryptedmedia

import "crypto/ed25519"

// StoppedClaim is client-reported provenance, never a historical capture lease.
// Its versioned domain is separate from immutable v1 encrypted artifact claims.
type StoppedClaim struct {
	Version         int    `json:"format_version"`
	AccountID       string `json:"account_id"`
	WorkspaceID     string `json:"workspace_id"`
	RecordingID     string `json:"recording_id"`
	RequestID       string `json:"request_id"`
	Mode            string `json:"mode"`
	ActiveMS        int64  `json:"active_ms"`
	ClientStartedMS int64  `json:"client_started_at_ms"`
	ClientStoppedMS int64  `json:"client_stopped_at_ms"`
	SigningKeyID    string `json:"signing_key_id"`
}

func (c StoppedClaim) SigningBytes() ([]byte, error) {
	if c.Version != 1 || c.ActiveMS <= 0 || c.ActiveMS > 9007199254740991 || c.ClientStartedMS < 946684800000 || c.ClientStoppedMS > 4102444800000 || c.ClientStoppedMS < c.ClientStartedMS || c.ActiveMS > c.ClientStoppedMS-c.ClientStartedMS+1000 {
		return nil, ErrContract
	}
	mode := byte(0)
	switch c.Mode {
	case "fast":
		mode = 1
	case "screenshots":
		mode = 2
	case "both":
		mode = 3
	default:
		return nil, ErrContract
	}
	out := []byte("Screen-Track stopped recording admission v1\x00")
	for _, id := range []string{c.AccountID, c.WorkspaceID, c.RecordingID, c.RequestID} {
		v, err := uuid(id)
		if err != nil {
			return nil, err
		}
		out = append(out, v...)
	}
	out = append(out, mode)
	out = u64(out, uint64(c.ActiveMS))
	out = u64(out, uint64(c.ClientStartedMS))
	out = u64(out, uint64(c.ClientStoppedMS))
	key, err := Digest(c.SigningKeyID)
	if err != nil {
		return nil, err
	}
	return append(out, key...), nil
}

func (c StoppedClaim) Verify(public []byte, signature string) error {
	message, err := c.SigningBytes()
	if err != nil {
		return err
	}
	sig, err := Decode(signature, 64, 64)
	if err != nil || len(public) != ed25519.PublicKeySize || KeyID(public) != c.SigningKeyID || !ed25519.Verify(public, message, sig) {
		return ErrContract
	}
	return nil
}
