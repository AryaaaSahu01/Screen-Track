package media

import (
	"errors"
	"io"
	"os"
)

var ErrCleanupBound = errors.New("media cleanup entry or depth budget exceeded")

// All managed writers share the allocation/upload locks with cleanup. Preflight
// unexpected trees before removing anything; never follow a symlink. Valid
// manifests contain at most4096 chunks and shallow fixed server directories.
func checkRemoval(root *os.Root, name string, budget *int, depth int) error {
	*budget--
	if *budget < 0 || depth > 4 {
		return ErrCleanupBound
	}
	info, err := root.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	child, err := root.OpenRoot(name)
	if err != nil {
		return err
	}
	defer child.Close()
	directory, err := child.Open(".")
	if err != nil {
		return err
	}
	defer directory.Close()
	for {
		entries, readErr := directory.ReadDir(64)
		for _, entry := range entries {
			if err = checkRemoval(child, entry.Name(), budget, depth+1); err != nil {
				return err
			}
		}
		if errors.Is(readErr, io.EOF) {
			return nil
		}
		if readErr != nil {
			return readErr
		}
	}
}
