package media

import (
	"context"
	"errors"
	"time"

	"github.com/AryaaaSahu01/Screen-Track/server/internal/db"
	"github.com/AryaaaSahu01/Screen-Track/server/internal/encryptedmedia"
)

var ErrEncryptedClaim = errors.New("encrypted media claim is invalid")
var ErrSignerRevoked = errors.New("encrypted media signer is inactive")

// Only public signatures/context are checked. This cannot check AEAD tags,
// decoding or video metadata and accepts no decryption/signing private keys.
func VerifyEncryption(u db.ScreenTrackMediaUpload, e db.GetMediaEncryptionRow, active bool) (encryptedmedia.Descriptor, error) {
	d, err := encryptedmedia.Parse(e.Descriptor)
	if err != nil || u.Representation != "encrypted_v1" || u.ContentType != encryptedmedia.ContentType || e.AccountID != u.AccountID || e.UploadID != u.ID || e.SignedGeneration != u.Generation ||
		d.AccountID != u.AccountID.String() || d.WorkspaceID != u.WorkspaceID.String() || d.RecordingID != u.RecordingID.String() || d.ArtifactID != u.RequestID.String() || d.Artifact != u.Artifact || d.Generation != u.Generation || d.CiphertextBytes != u.TotalBytes || d.CiphertextSHA256 != u.Sha256 || d.SigningKeyID != e.SigningKeyID {
		return d, ErrEncryptedClaim
	}
	if err = d.Verify(e.PublicKey); err != nil {
		return d, ErrEncryptedClaim
	}
	if active && e.RevokedAt.Valid {
		return d, ErrSignerRevoked
	}
	return d, nil
}
func (s *Service) VerifyEncrypted(ctx context.Context, u db.ScreenTrackMediaUpload, active bool) error {
	query, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	e, err := db.New(s.Pool).GetMediaEncryption(query, u.ID)
	if err != nil {
		return err
	}
	_, err = VerifyEncryption(u, e, active)
	return err
}
