package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

const sdkVersion = "0.8.7"

// These pins also identify compatible on-disk runtimes in the release manifest.
//
//go:embed guest_runtime.json
var guestRuntime []byte

var guestPins = func() object {
	pins, err := parseObject(guestRuntime)
	if err != nil || pins.str("python") == "" || pins.str("uv") == "" || pins.str(runtime.GOARCH) == "" {
		panic("Invalid embedded guest runtime")
	}
	return pins
}()
var pythonVersion = guestPins.str("python")
var uvVersion = guestPins.str("uv")

// Release archive, executable and firmware SHA-256 from the same
// microsandbox release. Do not select an arbitrary system installation.
type runtimePin struct{ archive, msb, firmware string }

var pins = map[string]runtimePin{
	"darwin-arm64":    {"1956b5435c507b37953a03042d4ef9b82a9874a7016432a893552cd927f8a37f", "5f2392c9ff838fb6df111d9c178592b5362c57eb29401ebdb0f04c6d58fed1ac", "ffce321daf9a1d17c4d6fe6d54104ccce45815630ae6daa81e281050d8055da7"},
	"linux-arm64-gnu": {"32df073f60645ba4be28b10beac30b47b6ea2d1511d42064efc9a49cdf7ead6d", "56130a88978547d97e783e84ac5a95670d3a574d8d954c0c52fb52ba713185f9", "652f4d827cd4c86457d56bd4530a16dd2304afd6f080e12e8f4137bb83637abd"},
	"linux-x64-gnu":   {"7a7b6914f58bc0806585b128ce99b26088b2572a42be87531ef4424281b42572", "bb2eca72f33bd845c65c7f693d4e12a2e1c0bab3d6c931aef84af6173b15fc5e", "2b7ac057570c7b83ea418ddb88e5b6f1767427c3bf341837cc47123fdc83e161"},
}

func platform() string {
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	if runtime.GOOS == "linux" {
		return "linux-" + arch + "-gnu"
	}
	return runtime.GOOS + "-" + arch
}

func imageName() string { return guestPins.str(runtime.GOARCH) }

//go:embed runner.py files.py git_bridge.py git_workspace.py transfer.py provision.py
var helpers embed.FS
var helperNames = []string{"runner.py", "files.py", "git_bridge.py", "git_workspace.py", "transfer.py", "provision.py"}

func helperBytes(file string) []byte {
	b, err := helpers.ReadFile(file)
	if err != nil {
		panic("Missing embedded guest helper")
	}
	return b
}

func helperID() string {
	var files [][2]string
	for _, file := range helperNames {
		files = append(files, [2]string{file, digest(helperBytes(file))})
	}
	return fingerprint(pythonVersion, uvVersion, files)
}

func verifyFile(file, want string, maxSize int64) error {
	invalid := errors.New("Missing or unsafe runtime file. Reinstall OpenSwarm.")
	if actual, err := filepath.EvalSymlinks(file); err != nil || actual != file {
		return invalid
	}
	f, err := os.OpenFile(file, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return invalid
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Size() > maxSize {
		return invalid
	}
	h := sha256.New()
	if _, err := io.Copy(h, io.LimitReader(f, maxSize+1)); err != nil || hex.EncodeToString(h.Sum(nil)) != want {
		return errors.New("Microsandbox runtime digest mismatch. Reinstall OpenSwarm.")
	}
	return nil
}

func vmHome(c *client) string { return filepath.Join(c.home, ".openswarm", "vm") }

// The SDK reads an existing library before comparing it to its embedded
// bytes. Only allow a normal file in our own private runtime tree.
func checkRuntimeCache(home string) error {
	for _, part := range []string{"bin", "lib", filepath.Join("lib", "v"+sdkVersion)} {
		dir := filepath.Join(home, part)
		info, err := os.Lstat(dir)
		if !errors.Is(err, os.ErrNotExist) && (err != nil || !info.IsDir() || info.Mode().Perm()&0022 != 0) {
			return errors.New("Unsafe runtime directory")
		}
	}
	name := "libmicrosandbox_go_ffi.so"
	if runtime.GOOS == "darwin" {
		name = "libmicrosandbox_go_ffi.dylib"
	}
	info, err := os.Lstat(filepath.Join(home, "lib", "v"+sdkVersion, name))
	if !errors.Is(err, os.ErrNotExist) && (err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Size() > 80*MiB || info.Sys().(*syscall.Stat_t).Nlink != 1) {
		return errors.New("Unsafe native library")
	}
	return nil
}

// Called once, only by a command which needs a VM. By now the API client
// has captured its origin and grant. Clear the host environment before any
// native code runs or can inherit credentials in a detached process.
func localRuntime(c *client, install bool) (sandboxHost, error) {
	pin, ok := pins[platform()]
	if !ok || msb.SDKVersion() != sdkVersion {
		return nil, errors.New("Use Apple silicon macOS or native glibc Linux on arm64 or x64 with KVM")
	}
	if os.Getuid() == 0 {
		return nil, errors.New("Use a regular user account for research")
	}
	for _, val := range os.Environ() {
		k, _, _ := strings.Cut(val, "=")
		if strings.HasPrefix(k, "MSB_") || strings.HasPrefix(k, "NAPI_RS_") {
			return nil, errors.New("Unset the conflicting " + k + " setting before using a local VM")
		}
	}
	home := vmHome(c)
	if err := privateDir(filepath.Dir(home)); err != nil {
		return nil, err
	}
	if err := privateDir(home); err != nil {
		return nil, err
	}
	config := filepath.Join(home, "config.json")
	if exists(config) {
		return nil, errors.New("Use a private OpenSwarm runtime directory without external settings")
	}
	if err := checkSocket(home); err != nil {
		return nil, err
	}
	paths := map[string]string{"HOME": c.home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "MSB_HOME": home, "MSB_CONFIG_PATH": config, "MSB_BACKEND": "local"}
	for _, k := range []string{"USER", "LOGNAME", "TMPDIR"} {
		if v, ok := os.LookupEnv(k); ok {
			paths[k] = v
		}
	}
	os.Clearenv()
	for k, v := range paths {
		if err := os.Setenv(k, v); err != nil {
			return nil, err
		}
	}
	if err := checkRuntimeCache(home); err != nil {
		return nil, err
	}
	fw := "libkrunfw.so.5.6.1"
	if runtime.GOOS == "darwin" {
		fw = "libkrunfw.5.dylib"
	}
	exe := filepath.Join(home, "bin", "msb")
	lib := filepath.Join(home, "lib", fw)
	// Serialize installation only. The SDK atomically materializes and
	// verifies its embedded FFI library. Other agents can attach concurrently.
	if install && (!exists(exe) || !exists(lib)) {
		if err := privateDir(c.root); err != nil {
			return nil, err
		}
		release, err := reserve(filepath.Join(c.root, "native"), 5*time.Minute)
		if err != nil {
			return nil, err
		}
		defer release()
		if err := checkRuntimeCache(home); err != nil {
			return nil, err
		}
	}
	if !exists(exe) && !exists(lib) && install {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		_, err := msb.InstallRuntime(ctx, msb.RuntimeConfig{Home: home}, msb.InstallOptions{Version: sdkVersion, ExpectedArchiveSHA256: pin.archive})
		if err != nil {
			return nil, fmt.Errorf("Install verified Microsandbox runtime: %w", err)
		}
	}
	if err := verifyFile(exe, pin.msb, 80*MiB); err != nil {
		return nil, err
	}
	if err := verifyFile(lib, pin.firmware, 80*MiB); err != nil {
		return nil, err
	}
	if syscall.Access(exe, 1) != nil {
		return nil, errors.New("Microsandbox runtime is not executable")
	}
	if err := os.Setenv("MSB_PATH", exe); err != nil {
		return nil, err
	}
	if err := os.Setenv("MSB_LIBKRUNFW_PATH", lib); err != nil {
		return nil, err
	}
	selected, err := msb.ResolveRuntime(msb.RuntimeConfig{Home: home, MSBPath: exe, LibkrunfwPath: lib})
	if err != nil || selected.MSBPath != exe || selected.LibkrunfwPath != lib {
		return nil, errors.New("Unexpected Microsandbox runtime. Reinstall OpenSwarm.")
	}
	local, err := msb.NewLocalContext(msb.LocalOptions{Home: home, ConfigPath: config})
	if err != nil {
		return nil, err
	}
	info, err := local.Info()
	if err != nil || info.Kind != msb.ContextLocal || info.Profile != "" || info.APIURL != "" {
		return nil, errors.New("A local Microsandbox backend is required")
	}
	return nativeHost{local.Sandboxes(), home}, nil
}

func checkDisk(home string, bytes int64) (int64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(home, &s); err != nil {
		return 0, err
	}
	available := int64(s.Bavail) * int64(s.Bsize) / MiB
	required := (bytes+MiB-1)/MiB + 1024
	if available < required {
		return 0, fmt.Errorf("Free at least %d MiB on the host for the mission VM", required)
	}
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

func checkHost(home string, mem, disk int) (object, error) {
	if err := checkSocket(home); err != nil {
		return nil, err
	}
	available, total, err := memory()
	if err != nil {
		return nil, err
	}
	if available < int64(mem+256) || total < int64(mem+1024) {
		return nil, errors.New("Free memory, stop another VM or reduce the configured memory limit")
	}
	free, err := checkDisk(home, int64(disk)*MiB)
	if err != nil {
		return nil, err
	}
	return object{"availableMemoryMiB": available, "availableDiskMiB": free}, nil
}

func hasCredentialHelper(root string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", "--exec-path")
	cmd.Dir = root
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1"}
	path, err := cmd.Output()
	if err != nil {
		return false
	}
	for _, dir := range append(filepath.SplitList(os.Getenv("PATH")), strings.TrimSpace(string(path))) {
		if filepath.IsAbs(dir) && syscall.Access(filepath.Join(dir, "git-"+credentialHelper()), 1) == nil {
			return true
		}
	}
	return false
}

func probeHost(c *client, setup bool) (object, error) {
	if err := privateDir(c.root); err != nil {
		return nil, err
	}
	helper := c.developer || hasCredentialHelper(c.root)
	local, err := localRuntime(c, true)
	if err != nil {
		return nil, err
	}
	report, err := checkHost(vmHome(c), defaults.Memory, defaults.Disk*1024)
	if err != nil {
		return nil, err
	}
	if !helper {
		return nil, errors.New("Install git-" + credentialHelper() + " and unlock your OS credential store")
	}
	report.merge(object{"platform": platform(), "sandbox": "microsandbox", "sdk": sdkVersion, "runtime": sdkVersion, "image": imageName(), "python": pythonVersion, "uv": uvVersion, "credentialHelper": credentialHelper()})
	if !setup {
		return report, nil
	}
	effective, err := setupProbe(local, c.root)
	if err != nil {
		return nil, err
	}
	return report.merge(object{"effective": effective, "verified": true}), nil
}

func provision(s machine, mode string) (object, error) {
	assets := map[string]string{}
	home, user, timeout := "/", "1000:1000", 15*time.Second
	if mode != "verify" {
		home, user = "/root", "0:0"
		if mode == "install" {
			timeout = 480 * time.Second
		}
	}
	for _, file := range helperNames {
		b := helperBytes(file)
		if mode != "verify" {
			assets[file] = base64.StdEncoding.EncodeToString(b)
		} else {
			assets[file] = digest(b)
		}
	}
	input := jsonBytes(object{"image": imageName(), "python": pythonVersion, "uv": uvVersion, "assets": assets})
	args := []string{"-i", "PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME=" + home, "LANG=C.UTF-8", "/usr/local/bin/python3", "-ISB", "-c", string(helperBytes("provision.py")), mode}
	result, err := toolCommand(s, "/usr/bin/env", args, user, timeout, input)
	if err != nil {
		return nil, fmt.Errorf("Guest tool %s failed. %w", mode, err)
	}
	tools, err := parseObject(result)
	if err != nil || tools.str("image") != imageName() || tools.str("python") != pythonVersion || tools.str("uv") != uvVersion {
		return nil, errors.New("Unexpected guest tools. Preserve the disk and check the installation.")
	}
	for _, k := range []string{"git", "lfs", "rg"} {
		s := tools.str(k)
		if len(s) < 1 || len(s) > 128 || sanitize(s) != s {
			return nil, errors.New("Unexpected guest tool version")
		}
	}
	if mode != "verify" {
		return provision(s, "verify")
	}
	return tools, nil
}
