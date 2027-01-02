package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Unlike os.Open, the raw Win32 calls below do not handle deep workspace
// paths for us. Only prefix canonical local paths, never a device or share.
func nativePath(path string) (*uint16, error) {
	if len(path) >= 248 && filepath.IsAbs(path) && len(filepath.VolumeName(path)) == 2 {
		path = `\\?\` + filepath.Clean(path)
	}
	return windows.UTF16PtrFromString(path)
}

// Create a protected directory from the outset. Go's Unix permission bits
// do not control Windows access. Never rewrite an existing directory's ACL.
func makePrivate(path string) error {
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if dir := filepath.Dir(path); dir != path {
		if err := makePrivate(dir); err != nil {
			return err
		}
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + user.User.Sid.String() + ")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
	if err != nil {
		return err
	}
	name, err := nativePath(path)
	if err != nil {
		return err
	}
	sa := windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(sa))
	if err := windows.CreateDirectory(name, &sa); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return os.NewSyscallError("CreateDirectory(private state)", err)
	}
	return nil
}

// Restrict state, DLLs and releases to the current user, SYSTEM and local
// administrators. Reject unrecognized allow entries and null DACLs.
func privateHandle(handle windows.Handle) bool {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return false
	}
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !(owner.Equals(user.User.Sid) || owner.IsWellKnown(windows.WinBuiltinAdministratorsSid) && elevated()) {
		return false
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil {
		return false
	}
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(acl, i, &ace); err != nil {
			return false
		}
		if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return false
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !sid.Equals(user.User.Sid) && !sid.IsWellKnown(windows.WinLocalSystemSid) && !sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) {
			return false
		}
	}
	return true
}

const sharedAccess = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE

func openHandle(path string, access, flags uint32) (windows.Handle, error) {
	name, err := nativePath(path)
	if err != nil {
		return windows.InvalidHandle, err
	}
	h, err := windows.CreateFile(name, access, sharedAccess, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT|flags, 0)
	if err != nil {
		return windows.InvalidHandle, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return h, nil
}

func safeDirectory(path string, _ os.FileInfo, _ bool) bool {
	h, err := openHandle(path, windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES, windows.FILE_FLAG_BACKUP_SEMANTICS)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	return windows.GetFileInformationByHandle(h, &info) == nil && info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) == windows.FILE_ATTRIBUTE_DIRECTORY && privateHandle(h)
}

func openRegular(path string) (*os.File, error) {
	h, err := openHandle(path, windows.GENERIC_READ, 0)
	if err != nil {
		return nil, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil || info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 || info.NumberOfLinks != 1 {
		windows.CloseHandle(h)
		return nil, errors.New("Expected a regular file without links")
	}
	return os.NewFile(uintptr(h), path), nil
}

func safeFile(f *os.File, _ os.FileInfo, _ bool) bool {
	ok := privateHandle(windows.Handle(f.Fd()))
	runtime.KeepAlive(f)
	return ok
}

// Windows releases the exclusive handle and deletes its marker on process
// exit, including termination. Closing an old handle cannot unlock a new one.
func lock(path string) (func(), error) {
	name, err := nativePath(path)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(name, windows.GENERIC_WRITE|windows.DELETE, 0, nil, windows.CREATE_NEW, windows.FILE_FLAG_DELETE_ON_CLOSE|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if errors.Is(err, windows.ERROR_FILE_EXISTS) || errors.Is(err, windows.ERROR_ALREADY_EXISTS) || errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return nil, busy
	}
	if err != nil {
		return nil, os.NewSyscallError("CreateFile(workspace lock)", err)
	}
	f := os.NewFile(uintptr(h), path)
	return func() { _ = f.Close() }, nil
}
