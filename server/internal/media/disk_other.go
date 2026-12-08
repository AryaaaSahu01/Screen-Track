//go:build !linux

package media

func (s *Storage) FreeBytes() (int64, error) { return 0, ErrStorageUnavailable }
