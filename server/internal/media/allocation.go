package media

import (
	"context"
	"errors"
	"io"
	"os"
	"time"
)

func (s *Storage) allocateSpace(ctx context.Context, extra int64, work func() error) error {
	if s.allocation == nil {
		return work()
	}
	return s.allocation(ctx, extra, work)
}
func (s *Storage) discardTemporary(id, name string) error {
	root, err := s.directory(id, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	if name != "chunk.tmp" && name != "assemble.tmp" {
		return ErrLength
	}
	if err = root.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return syncDirectory(root)
}
func (s *Storage) WriteChunk(ctx context.Context, o Object, c Chunk, body io.Reader, duplicate bool) error {
	if duplicate {
		return stream(ctx, io.Discard, body, c.Length, c.SHA256)
	}
	err := s.VerifyChunk(ctx, o.ID, c)
	if err == nil {
		return stream(ctx, io.Discard, body, c.Length, c.SHA256)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err = s.discardTemporary(o.ID, "chunk.tmp"); err != nil {
		return err
	}
	return s.allocateSpace(ctx, c.Length, func() error { return s.writeChunk(ctx, o, c, body, false) })
}
func (s *Storage) Assemble(ctx context.Context, o Object, chunks []Chunk) error {
	err := s.Verify(ctx, o)
	if err == nil {
		return nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err = s.discardTemporary(o.ID, "assemble.tmp"); err != nil {
		return err
	}
	return s.allocateSpace(ctx, o.Size, func() error { return s.assemble(ctx, o, chunks) })
}
func (s *Storage) Seal(o Object) error {
	return s.allocateSpace(context.Background(), 0, func() error { return s.seal(o) })
}
func (s *Storage) Cleanup(o Object, keepData bool) error {
	return s.allocateSpace(context.Background(), 0, func() error { return s.cleanup(o, keepData) })
}
func (s *Storage) ProbeDirectory(ctx context.Context, o Object) (string, func(), error) {
	var directory string
	var cleanup func()
	err := s.allocateSpace(ctx, 64<<10, func() error { var err error; directory, cleanup, err = s.probeDirectory(o); return err })
	if err != nil {
		return "", nil, err
	}
	return directory, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = s.allocateSpace(ctx, 0, func() error { cleanup(); return nil })
	}, nil
}
func IsStorageFailure(err error) bool {
	var path *os.PathError
	var link *os.LinkError
	return errors.Is(err, ErrStorageUnavailable) || errors.As(err, &path) || errors.As(err, &link)
}
