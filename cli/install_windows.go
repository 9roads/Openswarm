package main

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

const exeSuffix = ".exe"
const downloadSuffix = ".exe"

// Go's filepath.EvalSymlinks stops at NTFS junctions. Resolve the file
// through the active junction once and keep that release for this command.
func resolveLauncher(path string) (string, error) {
	f, err := openRegular(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(f.Fd()), &buf[0], uint32(len(buf)), 0)
	if err != nil {
		return "", os.NewSyscallError("GetFinalPathNameByHandle", err)
	}
	if n >= uint32(len(buf)) {
		return "", errors.New("OpenSwarm launcher path too long")
	}
	resolved, ok := strings.CutPrefix(windows.UTF16ToString(buf[:n]), `\\?\`)
	if !ok || !filepath.IsAbs(resolved) || len(filepath.VolumeName(resolved)) != 2 {
		return "", errors.New("Use a local Windows drive for OpenSwarm")
	}
	return resolved, nil
}

// ACL and file type checks cover access on Windows. The executable lives
// in the selected release, so a locked image never needs replacing.
func matchesMode(info os.FileInfo, mode os.FileMode) bool { return info.Mode().Type() == mode.Type() }

func installPaths(_, current string) (string, map[string]string) {
	return filepath.Join(current, executable), map[string]string{}
}

// A local NTFS directory junction works for standard users without Developer
// Mode. Updating its existing reparse data switches the executable, skill
// and receipt in one operation without removing the current directory.
func setJunction(target, path string) error {
	if !filepath.IsAbs(target) || len(filepath.VolumeName(target)) != 2 {
		return errors.New("Use a local Windows drive for OpenSwarm")
	}
	subst, err := windows.UTF16FromString(`\??\` + target)
	if err != nil {
		return err
	}
	label, err := windows.UTF16FromString(target)
	if err != nil {
		return err
	}
	size := 16 + 2*(len(subst)+len(label))
	if size > 16*1024 {
		return errors.New("OpenSwarm installation path too long")
	}
	data := make([]byte, size)
	binary.LittleEndian.PutUint32(data, windows.IO_REPARSE_TAG_MOUNT_POINT)
	binary.LittleEndian.PutUint16(data[4:], uint16(size-8))
	binary.LittleEndian.PutUint16(data[10:], uint16(2*(len(subst)-1)))
	binary.LittleEndian.PutUint16(data[12:], uint16(2*len(subst)))
	binary.LittleEndian.PutUint16(data[14:], uint16(2*(len(label)-1)))
	for i, c := range append(subst, label...) {
		binary.LittleEndian.PutUint16(data[16+2*i:], c)
	}
	h, err := openHandle(path, windows.GENERIC_WRITE, windows.FILE_FLAG_BACKUP_SEMANTICS)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	var n uint32
	return windows.DeviceIoControl(h, windows.FSCTL_SET_REPARSE_POINT, &data[0], uint32(size), nil, 0, &n, nil)
}

func linkDirectory(target, path string) error {
	if err := os.Mkdir(path, 0700); err != nil {
		return err
	}
	if err := setJunction(target, path); err != nil {
		_ = os.Remove(path)
		return err
	}
	return nil
}

func activateRelease(stage, current, active string) error {
	if active != "" {
		return setJunction(stage, current)
	}
	tmp := stage + ".current"
	if err := linkDirectory(stage, tmp); err != nil {
		return err
	}
	defer os.Remove(tmp)
	return os.Rename(tmp, current)
}
