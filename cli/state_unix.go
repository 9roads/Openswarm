//go:build !windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

func private(stat os.FileInfo) bool {
	return stat.Sys().(*syscall.Stat_t).Uid == uint32(os.Getuid()) && stat.Mode().Perm()&0077 == 0
}

func makePrivate(path string) error { return os.MkdirAll(path, 0700) }

func openRegular(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}

func safeDirectory(_ string, stat os.FileInfo, personal bool) bool {
	if personal {
		return private(stat)
	}
	return stat.Mode().Perm()&0022 == 0
}

func safeFile(_ *os.File, stat os.FileInfo, personal bool) bool {
	if stat.Sys().(*syscall.Stat_t).Nlink != 1 {
		return false
	}
	if personal {
		return private(stat)
	}
	return stat.Mode().Perm()&0022 == 0
}

// Publish a nonempty directory atomically. Only remove the exact observed
// owner's marker. A new process racing stale-lock recovery keeps its lock.
var ownerMarker = regexp.MustCompile(`^[1-9][0-9]*-[0-9a-f-]{36}$`)

func clearLock(dir, token string) {
	if err := syscall.Unlink(filepath.Join(dir, token)); err == nil || errors.Is(err, syscall.ENOENT) {
		_ = syscall.Rmdir(dir)
	}
}

func lock(path string) (func(), error) {
	token := strconv.Itoa(os.Getpid()) + "-" + newID()
	draft, err := os.MkdirTemp(filepath.Dir(path), filepath.Base(path)+".*")
	if err != nil {
		return nil, err
	}
	if err = os.WriteFile(filepath.Join(draft, token), nil, 0600); err != nil {
		_ = os.Remove(draft)
		return nil, err
	}
	if info, err := os.Lstat(path); err == nil && info.IsDir() {
		if entries, err := os.ReadDir(path); err == nil && len(entries) == 1 && ownerMarker.MatchString(entries[0].Name()) {
			old := entries[0].Name()
			p, _, _ := strings.Cut(old, "-")
			if pid, err := strconv.ParseInt(p, 10, 32); err == nil && syscall.Kill(int(pid), 0) == syscall.ESRCH {
				clearLock(path, old)
			}
		}
	}
	if err = syscall.Rename(draft, path); err != nil {
		clearLock(draft, token)
		if err == syscall.EEXIST || err == syscall.ENOTEMPTY || err == syscall.ENOENT {
			return nil, busy
		}
		return nil, err
	}
	return func() { clearLock(path, token) }, nil
}
