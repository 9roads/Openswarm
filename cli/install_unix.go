//go:build !windows

package main

import (
	"os"
	"path/filepath"
)

const exeSuffix = ""
const downloadSuffix = ".bin"

func resolveLauncher(path string) (string, error) { return filepath.EvalSymlinks(path) }

func matchesMode(info os.FileInfo, mode os.FileMode) bool {
	return private(info) && info.Mode() == mode
}

func installPaths(prefix, current string) (string, map[string]string) {
	launcher := filepath.Join(prefix, "bin", "openswarm")
	return launcher, map[string]string{launcher: filepath.Join(current, executable)}
}

func linkDirectory(target, path string) error { return os.Symlink(target, path) }

func activateRelease(stage, current, _ string) error {
	tmp := stage + ".current"
	if err := os.Symlink(stage, tmp); err != nil {
		return err
	}
	defer os.Remove(tmp)
	return os.Rename(tmp, current)
}
