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
	"path/filepath"
	"runtime"
	"strings"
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
	"windows-x64":     {"a8504e2559896920c86908d69eb03c5ebb853cd7ea66cee9dbbec083b595752e", "05f8fc16dcd0a680a87b9c18c8cd28ab97f63e4a42e9c97cd6b2ef63750e78ac", "3a9d045972633a3a4cccff1afa57bc6036c0febb0f20ceff4561bb06a5013435"},
	"windows-arm64":   {"27e16fb0a6f434d9bd0276e36664c506d5d783709b307105caafd75a065dd4ed", "890a81e31998316a54376a9ad820422c71f19c236f01660af0eea4c3ac81184b", "9ce453879c0daeacff3cd0462bb99f7bd2c38f8b325c5666a88d26d0beaf1260"},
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
	f, err := openRegular(file)
	if err != nil {
		return invalid
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || !safeFile(f, info, false) || info.Size() > maxSize {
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
		if !errors.Is(err, os.ErrNotExist) && (err != nil || !info.IsDir() || !safeDirectory(dir, info, false)) {
			return errors.New("Unsafe runtime directory")
		}
	}
	path := filepath.Join(home, "lib", "v"+sdkVersion, ffiFilename())
	f, err := openRegular(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errors.New("Unsafe native library")
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 80*MiB || !safeFile(f, info, false) {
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
		return nil, errors.New("Unsupported OpenSwarm platform or Microsandbox version")
	}
	if elevated() {
		return nil, errors.New("Use a regular user account for research")
	}
	return prepareRuntime(c, install, pin)
}

func prepareRuntime(c *client, install bool, pin runtimePin) (sandboxHost, error) {
	for _, val := range os.Environ() {
		k, _, _ := strings.Cut(val, "=")
		k = strings.ToUpper(k)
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
	paths, err := runtimeEnvironment(c.home)
	if err != nil {
		return nil, err
	}
	paths["MSB_HOME"], paths["MSB_CONFIG_PATH"], paths["MSB_BACKEND"] = home, config, "local"
	os.Clearenv()
	for k, v := range paths {
		if err := os.Setenv(k, v); err != nil {
			return nil, err
		}
	}
	if err := checkRuntimeCache(home); err != nil {
		return nil, err
	}
	exe := filepath.Join(home, "bin", runtimeBinary)
	fw := firmwareFilename()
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
	if !executableFile(exe) {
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
	available, err := freeDiskMiB(home)
	if err != nil {
		return 0, err
	}
	required := (bytes+MiB-1)/MiB + 1024
	if available < required {
		return 0, fmt.Errorf("Free at least %d MiB on the host for the mission VM", required)
	}
	return available, nil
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
		return nil, errors.New("Configure " + credentialHelper() + " and unlock your OS credential store")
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
