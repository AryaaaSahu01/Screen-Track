//go:build linux

package media

import (
	"math"
	"syscall"
)

func (s *Storage) FreeBytes() (int64, error) {
	if err := s.Health(); err != nil {
		return 0, err
	}
	file, err := s.root.Open(".")
	if err != nil {
		return 0, ErrStorageUnavailable
	}
	defer file.Close()
	var info syscall.Statfs_t
	if err = syscall.Fstatfs(int(file.Fd()), &info); err != nil || info.Bsize <= 0 || info.Bavail > math.MaxInt64/uint64(info.Bsize) {
		return 0, ErrStorageUnavailable
	}
	return int64(info.Bavail) * info.Bsize, nil
}
