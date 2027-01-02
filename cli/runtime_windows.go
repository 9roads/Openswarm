package main

import (
	"errors"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

const runtimeBinary = "msb.exe"

func ffiFilename() string      { return "libmicrosandbox_go_ffi.dll" }
func firmwareFilename() string { return "libkrunfw.dll" }

func elevated() bool {
	var elevation, returned uint32
	err := windows.GetTokenInformation(windows.GetCurrentProcessToken(), windows.TokenElevation, (*byte)(unsafe.Pointer(&elevation)), 4, &returned)
	return err != nil || returned != 4 || elevation != 0
}

// Windows checks execute permission at process creation. The runtime has
// already passed our file, ACL and digest checks.
func executableFile(path string) bool { return filepath.Ext(path) == ".exe" }

func runtimeEnvironment(home string) (map[string]string, error) {
	// Only use system directories to resolve the signed system libraries
	// required by the SDK. It loads its own DLL by verified absolute path.
	if err := windows.SetDefaultDllDirectories(windows.LOAD_LIBRARY_SEARCH_SYSTEM32); err != nil {
		return nil, os.NewSyscallError("SetDefaultDllDirectories", err)
	}
	root, err := windows.GetWindowsDirectory()
	if err != nil {
		return nil, os.NewSyscallError("GetWindowsDirectory", err)
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, os.NewSyscallError("GetSystemDirectory", err)
	}
	// The SDK resolves its machine policy with SHGetKnownFolderPath. The
	// shell expands SystemDrive and ALLUSERSPROFILE even with ProgramData set.
	data, err := windows.KnownFolderPath(windows.FOLDERID_ProgramData, 0)
	if err != nil {
		return nil, os.NewSyscallError("SHGetKnownFolderPath(ProgramData)", err)
	}
	paths := map[string]string{
		"HOME": home, "USERPROFILE": home, "SystemRoot": root, "WINDIR": root,
		"SystemDrive": filepath.VolumeName(root), "PATH": system + ";" + root,
		"ProgramData": data, "ALLUSERSPROFILE": data,
	}
	for _, k := range []string{"TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "USERNAME"} {
		if value, ok := os.LookupEnv(k); ok {
			paths[k] = value
		}
	}
	return paths, nil
}

func freeDiskMiB(home string) (int64, error) {
	path, err := nativePath(home)
	if err != nil {
		return 0, err
	}
	var free uint64
	if err := windows.GetDiskFreeSpaceEx(path, &free, nil, nil); err != nil {
		return 0, os.NewSyscallError("GetDiskFreeSpaceEx", err)
	}
	return int64(free / MiB), nil
}

// Ask WHP itself. A machine running inside Hyper-V can have a hypervisor
// but no Windows Hypervisor Platform API for creating guest partitions.
func checkHypervisor() error {
	unavailable := errors.New("Windows Hypervisor Platform (WHP) is unavailable. Check hardware virtualization, enable Windows Hypervisor Platform in Windows Features and restart Windows.")
	proc := windows.NewLazySystemDLL("WinHvPlatform.dll").NewProc("WHvGetCapability")
	if err := proc.Find(); err != nil {
		return unavailable
	}
	var caps [256]uint32
	var returned uint32
	const hypervisorPresent = 0
	result, _, _ := proc.Call(hypervisorPresent, uintptr(unsafe.Pointer(&caps)), unsafe.Sizeof(caps), uintptr(unsafe.Pointer(&returned)))
	if int32(result) < 0 || returned < 4 || caps[0] == 0 {
		return unavailable
	}
	return nil
}

func memory() (int64, int64, error) {
	if err := checkHypervisor(); err != nil {
		return 0, 0, err
	}
	var status struct {
		Length, Load                                                                                         uint32
		TotalPhys, AvailPhys, TotalPageFile, AvailPageFile, TotalVirtual, AvailVirtual, AvailExtendedVirtual uint64
	}
	status.Length = uint32(unsafe.Sizeof(status))
	proc := windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
	if ok, _, err := proc.Call(uintptr(unsafe.Pointer(&status))); ok == 0 {
		return 0, 0, os.NewSyscallError("GlobalMemoryStatusEx", err)
	}
	return int64(status.AvailPhys / MiB), int64(status.TotalPhys / MiB), nil
}

// The Windows backend uses named pipes, not Unix-domain socket paths.
func checkSocket(_ string) error { return nil }
