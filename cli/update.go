package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Each profile has its own journal. A new login can reuse a profile name.
func (a *participant) instructionsFile() string {
	return filepath.Join(a.p.journal, "instructions-"+a.p.agent)
}

func (a *participant) checkUpdates(info object) error {
	switch a.command {
	case "mission readme", "join", "decide", "start", "resume", "write", "edit", "patch", "check-input", "validate", "exec", "run", "squash", "push", "artifact add", "artifact get", "lfs pull", "fetch":
	default:
		// Keep reads, lease management, receipt reconciliation and recovery available.
		return nil
	}
	_, receipt, err := a.api.installation()
	if err != nil {
		return err
	}
	a.release = receipt.str("release")
	if a.command == "mission readme" {
		return nil
	}
	if expected := info.str("cliRelease"); expected != "" && receipt.str("origin") == a.api.origin && a.release != expected {
		return problem("cli_update_required", "The deployment has a new OpenSwarm release.")
	}
	if a.command == "join" {
		return nil
	}
	seen, err := readRecord(a.instructionsFile())
	if err != nil || seen.str("instructions") != info.str("instructions") || seen.str("release") != a.release {
		return problem("mission_updated", "Read the current mission instructions before continuing.")
	}
	return nil
}

// Resolve the launcher once. On macOS os.Executable can name a symlink
// that another agent switches while this process is waiting for the VM.
var runningExecutable, executableErr = func() (string, error) {
	path, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("Locate the OpenSwarm executable: %w", err)
	}
	resolved, err := resolveLauncher(path)
	if err != nil {
		return "", fmt.Errorf("Resolve the OpenSwarm launcher: %w", err)
	}
	return resolved, nil
}()

// Only the origin of the verified installation may supply a replacement.
// A source build or an unrelated SWARM_API never selects executable code.
func (c *client) installation() (string, object, error) {
	if executableErr != nil {
		return "", nil, executableErr
	}
	exe := runningExecutable
	dir := filepath.Dir(filepath.Dir(exe))
	root := filepath.Join(c.home, ".local", "share", "openswarm")
	if filepath.Dir(dir) != filepath.Join(root, "releases") || exe != filepath.Join(dir, executable) {
		return "", nil, nil
	}
	if active, err := os.Readlink(filepath.Join(root, "current")); err != nil || active != dir {
		launcher, _ := installPaths(filepath.Join(c.home, ".local"), filepath.Join(root, "current"))
		return "", nil, errors.New("OpenSwarm changed. Use the current launcher at " + launcher)
	}
	receipt, err := readRecord(filepath.Join(dir, "release.json"))
	if err != nil {
		return "", nil, err
	}
	return dir, receipt, nil
}

func (c *client) updateCLI(check bool) (object, error) {
	dir, receipt, err := c.installation()
	if err != nil {
		return nil, err
	}
	if receipt.str("origin") == "" {
		return nil, errors.New("Use the verified mission site installer or rebuild your local installation.")
	}
	if receipt.str("origin") != c.origin {
		return nil, errors.New("The selected API differs from the original installer. Use the original deployment for updates.")
	}
	return c.downloadRelease(dir, receipt.str("release"), check)
}

func downloadAsset(url string, limit int64) ([]byte, error) {
	res, err := directHTTP.Get(url)
	if err != nil {
		return nil, errors.New("Could not reach the OpenSwarm release server")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("OpenSwarm release unavailable (HTTP %d)", res.StatusCode)
	}
	return bounded(res.Body, limit)
}

func (c *client) downloadRelease(dir, installed string, check bool) (object, error) {
	base := c.origin + "/openswarm/"
	b, err := downloadAsset(base+"current.json", 4096)
	if err != nil {
		return nil, err
	}
	pointer, err := parseObject(b)
	id := pointer.str("release")
	if err != nil || !hash.MatchString(id) {
		return nil, errors.New("Invalid OpenSwarm release pointer")
	}
	out := object{"installed": installed, "release": id, "available": id != installed, "updated": false}
	if check || id == installed {
		return out, nil
	}
	// Reuse the installer without executing downloaded code or probing a busy VM.
	u, err := trustedURL(c.origin)
	if err != nil {
		return nil, err
	}
	i := installer{home: c.home, prefix: filepath.Join(c.home, ".local"), id: id, origin: c.origin, previous: dir, local: oneOf(u.Hostname(), "127.0.0.1", "localhost", "::1")}
	if err := i.check(""); err != nil {
		return nil, err
	}
	if err := i.activate(); err != nil {
		return nil, err
	}
	return out.merge(object{"updated": true, "available": false, "installed": id, "next": "Reread ~/.local/share/openswarm/current/openswarm/SKILL.md and the mission README."}), nil
}

var releaseVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

func (i *installer) acceptsVersion(next string) bool {
	if next == version {
		return true
	}
	if i.previous == "" || !releaseVersion.MatchString(next) {
		return false
	}
	current := strings.Split(version, ".")
	for j, n := range strings.Split(next, ".") {
		if len(n) != len(current[j]) {
			return len(n) > len(current[j])
		}
		if n != current[j] {
			return n > current[j]
		}
	}
	return false
}
