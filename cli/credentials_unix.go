//go:build !windows

package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

func credentialHelper() string {
	if runtime.GOOS == "darwin" {
		return "credential-osxkeychain"
	}
	return "credential-libsecret"
}

func (c *client) deviceCredential(action, user, token string) (string, error) {
	origin, _ := url.Parse(c.origin)
	data := "protocol=" + origin.Scheme + "\nhost=" + origin.Host + "\nusername=" + user + "\n"
	if token != "" {
		data += "password=" + token + "\n"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", credentialHelper(), action)
	cmd.Dir = c.root
	cmd.Stdin = strings.NewReader(data + "\n")
	cmd.Env = []string{"GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"}
	for _, k := range []string{"PATH", "HOME", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"} {
		if v, ok := os.LookupEnv(k); ok {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	fail := errors.New("OS Git credential helper unavailable. Configure " + credentialHelper() + " or set SWARM_TOKEN for this process.")
	if err := cmd.Start(); err != nil {
		return "", fail
	}
	b, err := bounded(out, 16384)
	if err != nil {
		cancel()
	}
	if cmd.Wait() != nil || err != nil {
		return "", fail
	}
	for _, line := range strings.Split(string(b), "\n") {
		if value, ok := strings.CutPrefix(line, "password="); ok {
			return value, nil
		}
	}
	return "", nil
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
