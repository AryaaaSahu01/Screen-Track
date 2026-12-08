package media

import (
	"context"
	"errors"
	"io"
	"os"
)

var ErrStorageUnavailable = errors.New("private storage unavailable")
var ErrStoragePressure = errors.New("private storage capacity exhausted")

func (s *Storage) Health() error {
	named, err := os.Lstat(s.root.Name())
	if err != nil || !named.IsDir() || named.Mode()&os.ModeSymlink != 0 || named.Mode().Perm()&0077 != 0 || named.Mode().Perm()&0700 != 0700 {
		return ErrStorageUnavailable
	}
	anchored, err := s.root.Stat(".")
	if err != nil || !os.SameFile(named, anchored) {
		return ErrStorageUnavailable
	}
	if s.storageID != "" {
		value, err := s.readIdentity()
		if err != nil || value != s.storageID+"\n" {
			return ErrStorageUnavailable
		}
	}
	return nil
}
func (s *Storage) readIdentity() (string, error) {
	input, err := regular(s.root, ".storage-id")
	if err != nil {
		return "", err
	}
	defer input.Close()
	data, err := io.ReadAll(io.LimitReader(input, 128))
	return string(data), err
}

// Initialization is called under the cross-process allocation lock. Existing
// identity is never overwritten, including when legacy adoption was requested.
func (s *Storage) EnsureIdentity(id string, adopt bool) error {
	if !validID(id) {
		return ErrStorageUnavailable
	}
	if err := s.Health(); err != nil {
		return err
	}
	value, err := s.readIdentity()
	if err == nil {
		if value != id+"\n" {
			return errors.New("media database and storage identity mismatch")
		}
		s.storageID = id
		if err := s.root.Remove(".storage-id.tmp"); err != nil && !errors.Is(err, os.ErrNotExist) {
			return ErrStorageUnavailable
		}
		return syncDirectory(s.root)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return ErrStorageUnavailable
	}
	entries, err := s.root.Open(".")
	if err != nil {
		return ErrStorageUnavailable
	}
	names, err := entries.Readdirnames(3)
	entries.Close()
	if err != nil && !errors.Is(err, io.EOF) {
		return ErrStorageUnavailable
	}
	if !adopt {
		for _, name := range names {
			if name != ".storage-id.tmp" {
				return errors.New("nonempty media root requires explicit verified legacy adoption")
			}
		}
	}
	if err = s.root.Remove(".storage-id.tmp"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return ErrStorageUnavailable
	}
	file, err := s.root.OpenFile(".storage-id.tmp", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return ErrStorageUnavailable
	}
	defer func() { file.Close(); s.root.Remove(".storage-id.tmp") }()
	if _, err = file.WriteString(id + "\n"); err != nil {
		return ErrStorageUnavailable
	}
	if err = file.Sync(); err != nil {
		return ErrStorageUnavailable
	}
	if err = file.Close(); err != nil {
		return ErrStorageUnavailable
	}
	if err = s.root.Link(".storage-id.tmp", ".storage-id"); err != nil {
		return ErrStorageUnavailable
	}
	if err = syncDirectory(s.root); err != nil {
		return ErrStorageUnavailable
	}
	s.storageID = id
	return nil
}
func (s *Storage) VerifyChunk(ctx context.Context, id string, chunk Chunk) error {
	root, err := s.directory(id, false)
	if err != nil {
		return err
	}
	defer root.Close()
	return verify(ctx, root, chunkName(chunk.Offset), chunk.Length, chunk.SHA256)
}
