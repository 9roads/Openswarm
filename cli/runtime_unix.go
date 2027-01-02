//go:build !windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

const runtimeBinary = "msb"

func elevated() bool                  { return os.Getuid() == 0 }
func executableFile(path string) bool { return syscall.Access(path, 1) == nil }
func ffiFilename() string {
	name := "libmicrosandbox_go_ffi.so"
	if runtime.GOOS == "darwin" {
		name = "libmicrosandbox_go_ffi.dylib"
	}
	return name
}
func firmwareFilename() string {
	fw := "libkrunfw.so.5.6.1"
	if runtime.GOOS == "darwin" {
		fw = "libkrunfw.5.dylib"
	}
	return fw
}
func runtimeEnvironment(home string) (map[string]string, error) {
	paths := map[string]string{"HOME": home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}
	for _, k := range []string{"USER", "LOGNAME", "TMPDIR"} {
		if v, ok := os.LookupEnv(k); ok {
			paths[k] = v
		}
	}
	return paths, nil
}
func freeDiskMiB(home string) (int64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(home, &s); err != nil {
		return 0, err
	}
	available := int64(s.Bavail) * int64(s.Bsize) / MiB
	return available, nil
}

func memory() (int64, int64, error) {
	var available, total int64
	if runtime.GOOS == "darwin" {
		hv, _ := exec.Command("/usr/sbin/sysctl", "-n", "kern.hv_support").Output()
		if strings.TrimSpace(string(hv)) != "1" {
			return 0, 0, errors.New("Hardware virtualization is unavailable on this Mac")
		}
		size, _ := exec.Command("/usr/sbin/sysctl", "-n", "hw.memsize").Output()
		total, _ = strconv.ParseInt(strings.TrimSpace(string(size)), 10, 64)
		stats, _ := exec.Command("/usr/bin/vm_stat").Output()
		for _, line := range strings.Split(string(stats), "\n") {
			k, v, _ := strings.Cut(line, ":")
			if !oneOf(k, "Pages free", "Pages inactive") {
				continue
			}
			n, _ := strconv.ParseInt(strings.TrimSuffix(strings.TrimSpace(v), "."), 10, 64)
			available += n * int64(os.Getpagesize())
		}
	} else {
		release, _ := os.ReadFile("/proc/sys/kernel/osrelease")
		device, err := os.Lstat("/dev/kvm")
		if strings.Contains(strings.ToLower(string(release)), "microsoft") || err != nil || device.Mode()&os.ModeCharDevice == 0 || syscall.Access("/dev/kvm", 6) != nil {
			return 0, 0, errors.New("Enable KVM and check your account access to /dev/kvm")
		}
		b, _ := os.ReadFile("/proc/meminfo")
		for _, line := range strings.Split(string(b), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			value, _ := strconv.ParseInt(fields[1], 10, 64)
			switch fields[0] {
			case "MemTotal:":
				total = value * 1024
			case "MemAvailable:":
				available = value * 1024
			}
		}
	}
	return available / MiB, total / MiB, nil
}

func checkSocket(home string) error {
	maxLen := 108
	if runtime.GOOS == "darwin" {
		maxLen = 104
	}
	if len(filepath.Join(home, "run", "sandboxes", strings.Repeat("0", 24), "control.sock")) >= maxLen {
		return errors.New("The local VM needs a shorter private home directory for its Unix sockets")
	}
	return nil
}
