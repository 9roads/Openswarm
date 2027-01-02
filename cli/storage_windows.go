package main

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	msb "github.com/superradcompany/microsandbox/sdk/go"
	"golang.org/x/sys/windows"
)

// Microsandbox 0.8.7 only reports allocated bytes on Unix. Use the same
// managed directory on Windows, excluding the shared runtime and image cache.
func (s nativeMachine) StorageUsage(ctx context.Context) (*msb.StorageItemUsage, error) {
	usage, err := s.Sandbox.StorageUsage(ctx)
	if err == nil && usage.AllocatedBytes == nil {
		usage.AllocatedBytes = windowsAllocation(os.Getenv("MSB_HOME"), usage.Path)
	}
	return usage, err
}

// Count each file once, without reading its contents or following junctions.
// If a file disappears or is inaccessible, the total is unknown.
func windowsAllocation(home, directory string) *uint64 {
	rel, err := filepath.Rel(home, strings.TrimPrefix(directory, `\\?\`))
	if err != nil || !filepath.IsAbs(home) || !filepath.IsLocal(rel) || rel == "." {
		return nil
	}
	base, err := os.OpenRoot(home)
	if err != nil {
		return nil
	}
	defer base.Close()
	root, err := base.OpenRoot(rel)
	if err != nil {
		return nil
	}
	defer root.Close()
	var total uint64
	seen := map[[3]uint32]bool{}
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		f, err := root.Open(filepath.FromSlash(name))
		if err != nil {
			return err
		}
		defer f.Close()
		h := windows.Handle(f.Fd())
		var info windows.ByHandleFileInformation
		if err := windows.GetFileInformationByHandle(h, &info); err != nil {
			return err
		}
		id := [3]uint32{info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow}
		if seen[id] {
			return nil
		}
		seen[id] = true
		// FILE_STANDARD_INFO starts with AllocationSize. For sparse and
		// compressed files use FILE_COMPRESSION_INFO.CompressedFileSize.
		class := uint32(windows.FileStandardInfo)
		if info.FileAttributes&(windows.FILE_ATTRIBUTE_SPARSE_FILE|windows.FILE_ATTRIBUTE_COMPRESSED) != 0 {
			class = windows.FileCompressionInfo
		}
		var data [3]uint64
		if err := windows.GetFileInformationByHandleEx(h, class, (*byte)(unsafe.Pointer(&data)), uint32(unsafe.Sizeof(data))); err != nil {
			return err
		}
		total += data[0]
		return nil
	})
	if err != nil {
		return nil
	}
	return &total
}
