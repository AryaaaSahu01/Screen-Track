package media

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

var (
	ErrDigest = errors.New("media checksum does not match")
	ErrLength = errors.New("media length does not match")
	ErrBusy   = errors.New("media operation is busy")
)

type Object struct {
	ID     string
	Size   int64
	SHA256 string
}
type Chunk struct {
	Offset, Length int64
	SHA256         string
}
type Manifest struct {
	Width      int32 `json:"width"`
	Height     int32 `json:"height"`
	DurationMS int64 `json:"duration_ms"`
}
type Storage struct {
	root       *os.Root
	storageID  string
	allocation func(context.Context, int64, func() error) error
}

func NewID() pgtype.UUID {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&15 | 64
	b[8] = b[8]&63 | 128
	return pgtype.UUID{Bytes: b, Valid: true}
}

func OpenStorage(directory string) (*Storage, error) {
	if !filepath.IsAbs(directory) {
		return nil, fmt.Errorf("private media root must be absolute")
	}
	if err := os.MkdirAll(directory, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(directory)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0077 != 0 {
		return nil, fmt.Errorf("media root must be a private nonsymlink directory (0700)")
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	return &Storage{root: root}, nil
}

func (s *Storage) Close() error { return s.root.Close() }

func validID(id string) bool {
	var value pgtype.UUID
	return value.Scan(id) == nil && value.Valid && value.String() == id
}

func (s *Storage) directory(id string, create bool) (*os.Root, error) {
	if !validID(id) {
		return nil, fmt.Errorf("invalid internal media identifier")
	}
	if create {
		if err := s.root.Mkdir(id, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		if err := syncDirectory(s.root); err != nil {
			return nil, err
		}
	}
	info, err := s.root.Lstat(id)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("invalid media directory")
	}
	return s.root.OpenRoot(id)
}

type contextReader struct {
	context context.Context
	reader  io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.context.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func stream(ctx context.Context, destination io.Writer, source io.Reader, size int64, digest string) error {
	if size < 0 || size > 1<<30 {
		return ErrLength
	}
	hash := sha256.New()
	n, err := io.CopyBuffer(io.MultiWriter(destination, hash), contextReader{ctx, io.LimitReader(source, size+1)}, make([]byte, 32<<10))
	if err != nil {
		return err
	}
	if n != size {
		return ErrLength
	}
	if hex.EncodeToString(hash.Sum(nil)) != digest {
		return ErrDigest
	}
	return nil
}

func regular(root *os.Root, name string) (*os.File, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("media object is not a regular file")
	}
	return root.Open(name)
}

func verify(ctx context.Context, root *os.Root, name string, size int64, digest string) error {
	f, err := regular(root, name)
	if err != nil {
		return err
	}
	defer f.Close()
	return stream(ctx, io.Discard, f, size, digest)
}

func syncDirectory(root *os.Root) error {
	f, err := root.Open(".")
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func chunkName(offset int64) string { return fmt.Sprintf("chunks/%020d", offset) }

// Must be called while holding the per-upload advisory lock. No SQL transaction.
func (s *Storage) writeChunk(ctx context.Context, o Object, c Chunk, body io.Reader, duplicate bool) error {
	if duplicate {
		return stream(ctx, io.Discard, body, c.Length, c.SHA256)
	}
	root, err := s.directory(o.ID, true)
	if err != nil {
		return err
	}
	defer root.Close()
	if c.Offset < 0 || c.Length < 1 || c.Length > 8<<20 || c.Offset > o.Size-c.Length {
		return ErrLength
	}
	if err := root.Mkdir("chunks", 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	// A previous process may have stopped before linking this fixed temporary path.
	if err := root.Remove("chunk.tmp"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	f, err := root.OpenFile("chunk.tmp", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close(); _ = root.Remove("chunk.tmp") }()
	if err = stream(ctx, f, body, c.Length, c.SHA256); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = root.Link("chunk.tmp", chunkName(c.Offset)); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return err
		}
		if err = verify(ctx, root, chunkName(c.Offset), c.Length, c.SHA256); err != nil {
			return err
		}
	}
	chunks, err := root.OpenRoot("chunks")
	if err != nil {
		return err
	}
	defer chunks.Close()
	if err = syncDirectory(chunks); err != nil {
		return err
	}
	return syncDirectory(root)
}

func (s *Storage) assemble(ctx context.Context, o Object, chunks []Chunk) error {
	root, err := s.directory(o.ID, false)
	if err != nil {
		return err
	}
	defer root.Close()
	if err = verify(ctx, root, "data", o.Size, o.SHA256); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err = root.Remove("assemble.tmp"); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	output, err := root.OpenFile("assemble.tmp", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = output.Close(); _ = root.Remove("assemble.tmp") }()
	hash := sha256.New()
	var offset int64
	for _, chunk := range chunks {
		if chunk.Offset != offset || chunk.Length < 1 || chunk.Length > 8<<20 || offset > o.Size-chunk.Length {
			return ErrLength
		}
		input, err := regular(root, chunkName(chunk.Offset))
		if err != nil {
			return err
		}
		err = stream(ctx, io.MultiWriter(output, hash), input, chunk.Length, chunk.SHA256)
		_ = input.Close()
		if err != nil {
			return err
		}
		offset += chunk.Length
	}
	if offset != o.Size {
		return ErrLength
	}
	if hex.EncodeToString(hash.Sum(nil)) != o.SHA256 {
		return ErrDigest
	}
	if err = output.Sync(); err != nil {
		return err
	}
	if err = output.Close(); err != nil {
		return err
	}
	if err = root.Link("assemble.tmp", "data"); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return err
		}
		if err = verify(ctx, root, "data", o.Size, o.SHA256); err != nil {
			return err
		}
	}
	return syncDirectory(root)
}

func (s *Storage) Verify(ctx context.Context, o Object) error {
	root, err := s.directory(o.ID, false)
	if err != nil {
		return err
	}
	defer root.Close()
	return verify(ctx, root, "data", o.Size, o.SHA256)
}

func (s *Storage) Open(o Object) (*os.File, error) {
	root, err := s.directory(o.ID, false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := regular(root, "data")
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || info.Size() != o.Size {
		_ = f.Close()
		return nil, ErrLength
	}
	return f, nil
}

func (s *Storage) seal(o Object) error {
	root, err := s.directory(o.ID, false)
	if err != nil {
		return err
	}
	defer root.Close()
	return root.Chmod("data", 0400)
}

func (s *Storage) probeDirectory(o Object) (string, func(), error) {
	root, err := s.directory(o.ID, false)
	if err != nil {
		return "", nil, err
	}
	name := "probe-" + NewID().String()
	if err = root.Mkdir(name, 0700); err != nil {
		root.Close()
		return "", nil, err
	}
	if err = root.Link("data", name+"/input.media"); err != nil {
		_ = root.RemoveAll(name)
		root.Close()
		return "", nil, err
	}
	cleanup := func() { _ = root.RemoveAll(name); _ = root.Close() }
	return filepath.Join(s.root.Name(), o.ID, name), cleanup, nil
}

func (s *Storage) cleanup(o Object, keepData bool) error {
	if !validID(o.ID) {
		return ErrLength
	}
	budget := 8192
	if err := checkRemoval(s.root, o.ID, &budget, 0); err != nil {
		return err
	}
	if !keepData {
		if !validID(o.ID) {
			return fmt.Errorf("invalid internal media identifier")
		}
		if err := s.root.RemoveAll(o.ID); err != nil {
			return err
		}
		return syncDirectory(s.root)
	}
	root, err := s.directory(o.ID, false)
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	count := 0
	for {
		entries, err := dir.ReadDir(64)
		for _, entry := range entries {
			count++
			if count > 8192 {
				return fmt.Errorf("unexpected media directory entries")
			}
			if entry.Name() == "data" {
				continue
			}
			if entry.Name() != "chunks" && entry.Name() != "chunk.tmp" && entry.Name() != "assemble.tmp" && !strings.HasPrefix(entry.Name(), "probe-") {
				return fmt.Errorf("unexpected media directory entry")
			}
			if err := root.RemoveAll(entry.Name()); err != nil {
				return err
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
	}
	return syncDirectory(root)
}
