package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

type artifactFile struct {
	bytes []byte
	mode  os.FileMode
}

type installer struct {
	home, prefix, agent, id, base string
	origin, previous              string
	local                         bool
	files                         map[string]artifactFile
}

const executable = "bin/openswarm"

func install(args []string) error {
	flags := flag.NewFlagSet("install", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	agent := flags.String("agent", "", "")
	release := flags.String("release", "", "")
	local := flags.Bool("local", false, "")
	usage := errors.New("Expected install --release JOIN_TXT_URL --agent CLIENT")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *local == (*release != "") || !*local && *agent == "" {
		return usage
	}
	if !oneOf(*agent, "", "codex", "claude", "agents", "manual") {
		return errors.New("Use --agent codex, claude, agents or manual")
	}
	if _, ok := pins[platform()]; !ok || os.Getenv("WSL_INTEROP") != "" {
		return errors.New("A supported native host with virtualization is required")
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return errors.New("Expected an absolute home directory")
	}
	home, err = filepath.EvalSymlinks(home)
	if err != nil {
		return err
	}
	if executableErr != nil {
		return executableErr
	}
	path := runningExecutable
	i := installer{home: home, prefix: filepath.Join(home, ".local"), agent: *agent, base: filepath.Dir(path), local: *local}
	if i.local {
		i.id = filepath.Base(i.base)
		if prefix := os.Getenv("PREFIX"); prefix != "" {
			if !filepath.IsAbs(prefix) {
				return errors.New("Expected an absolute PREFIX")
			}
			i.prefix = filepath.Clean(prefix)
		}
	} else {
		u, err := trustedURL(*release)
		if err != nil {
			return errors.New("Expected an HTTPS release URL or a loopback pilot")
		}
		parts := strings.Split(u.EscapedPath(), "/")
		if len(parts) != 4 || parts[1] != "openswarm" || parts[3] != "join.txt" {
			return usage
		}
		i.id = parts[2]
		i.origin = u.Scheme + "://" + u.Host
		i.local = oneOf(u.Hostname(), "127.0.0.1", "localhost", "::1")
	}
	if !hash.MatchString(i.id) {
		return errors.New("Invalid release ID")
	}
	if err := i.check(path); err != nil {
		return err
	}
	return i.activate()
}

func readAsset(path string, limit int64) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > limit {
		return nil, errors.New("Invalid OpenSwarm release file")
	}
	return bounded(f, limit)
}

// The participant verifies the first executable against join.txt before
// running it. Recheck that exact binary and every installed byte as a set.
// No archive extraction, package manager or path from the manifest is used.
func (i *installer) check(path string) error {
	assetBytes := func(name string, max int64) ([]byte, error) {
		if i.previous != "" {
			return downloadAsset(i.origin+"/openswarm/"+i.id+"/"+name, max)
		}
		return readAsset(filepath.Join(i.base, name), max)
	}
	guide, err := assetBytes("join.txt", 65536)
	if err != nil || digest(guide) != i.id {
		return errors.New("Invalid release instructions")
	}
	pins := map[string]string{}
	for _, line := range strings.Split(string(guide), "\n") {
		sha, name, ok := strings.Cut(line, "  ")
		if ok && hash.MatchString(sha) {
			if _, exists := pins[name]; exists {
				return errors.New("Duplicate release pin")
			}
			pins[name] = sha
		}
	}
	read := func(name string, max int64) ([]byte, error) {
		data, err := assetBytes(name, max)
		if err != nil || digest(data) != pins[name] {
			return nil, errors.New("Digest mismatch for " + name)
		}
		return data, nil
	}
	b, err := read("manifest.json", MiB)
	if err != nil {
		return err
	}
	meta, err := parseObject(b)
	pilot, ok := meta["pilot"].(bool)
	if err != nil || !ok || pilot && !i.local || meta.integer("version") != 2 || !i.acceptsVersion(meta.str("cli")) || meta.str("sdk") != sdkVersion {
		return errors.New("Unsupported or unqualified participant release")
	}
	if meta.str("guest") != digest(guestRuntime) {
		return errors.New("Guest runtime changed. Keep the existing installation and disk, and contact the operator.")
	}
	asset := meta.obj("platforms").obj(platform())
	name := "openswarm-" + platform() + ".bin"
	if i.previous == "" && path != filepath.Join(i.base, name) || asset.str("file") != name || asset.str("sha256") != pins[name] {
		return errors.New("Unexpected OpenSwarm platform binary")
	}
	binary, err := read(name, 96*MiB)
	if err != nil {
		return err
	}
	skill, err := read("SKILL.md", MiB)
	if err != nil {
		return err
	}
	license, err := read("LICENSES.txt", MiB)
	if err != nil {
		return err
	}
	receipt := object{"release": i.id, "platform": platform(), "cli": meta.str("cli"), "sdk": sdkVersion, "sha256": pins[name], "setup": i.agent != "" || i.previous != ""}
	receipt.put("origin", i.origin)
	i.files = map[string]artifactFile{
		executable: {binary, 0700}, "openswarm/SKILL.md": {skill, 0600}, "LICENSES.txt": {license, 0600}, "release.json": {jsonBytes(receipt), 0600},
	}
	return nil
}

func (i *installer) intact(active string) bool {
	if !strings.HasPrefix(filepath.Base(active), "cli-"+i.id+"-") {
		return false
	}
	seen := 0
	err := filepath.Walk(active, func(path string, stat os.FileInfo, err error) error {
		invalid := errors.New("Unexpected installed file")
		if err != nil || !private(stat) {
			return invalid
		}
		rel, err := filepath.Rel(active, path)
		if err != nil {
			return err
		}
		if oneOf(rel, ".", "bin", "openswarm") {
			if stat.Mode() != os.ModeDir|0700 {
				return invalid
			}
			return nil
		}
		file, ok := i.files[rel]
		if !ok || stat.Mode() != file.mode || stat.Sys().(*syscall.Stat_t).Nlink != 1 {
			return invalid
		}
		if err := verifyFile(path, digest(file.bytes), 96*MiB); err != nil {
			return err
		}
		seen++
		return nil
	})
	return err == nil && seen == len(i.files)
}

func linkMatches(path, want string) (bool, error) {
	target, err := os.Readlink(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil || target != want {
		return false, errors.New("Refusing to replace unrelated installation at " + path)
	}
	return true, nil
}

func (i *installer) activate() error {
	join := filepath.Join
	dest := join(i.prefix, "share", "openswarm")
	releases, current := join(dest, "releases"), join(dest, "current")
	launcher := join(i.prefix, "bin", "openswarm")
	skill := join(current, "openswarm")
	links := map[string]string{launcher: join(current, executable)}
	if i.agent != "" && i.agent != "manual" {
		folder := ".agents"
		if i.agent == "claude" {
			folder = ".claude"
		}
		links[join(i.home, folder, "skills", "openswarm")] = skill
	}
	for _, dir := range []string{dest, releases} {
		if err := privateDir(dir); err != nil {
			return err
		}
	}
	release, err := reserve(join(dest, "install"), normalWait)
	if err != nil {
		return err
	}
	defer release()
	active, err := os.Readlink(current)
	if !os.IsNotExist(err) && (err != nil || filepath.Dir(active) != releases || filepath.Clean(active) != active) {
		return errors.New("Unexpected OpenSwarm installation at " + current)
	}
	for path, target := range links {
		if _, err := linkMatches(path, target); err != nil {
			return err
		}
	}
	var stage string
	created := []string{}
	success := false
	defer func() {
		if success {
			return
		}
		if now, _ := os.Readlink(current); now == active {
			for _, path := range created {
				if match, _ := linkMatches(path, links[path]); match {
					_ = os.Remove(path)
				}
			}
		}
		if stage != "" {
			_ = os.Remove(stage + ".current")
			_ = os.RemoveAll(stage)
		}
	}()
	c := &client{home: i.home, root: join(i.home, ".local", "state", "openswarm")}
	if i.intact(active) {
		// A verified repeat may add a new skill link while research is running.
		if i.agent != "" {
			if _, err := localRuntime(c, false); err != nil {
				return err
			}
		}
	} else {
		if i.previous != "" && active != i.previous {
			return errors.New("Another installation changed the active release. Run openswarm update --check.")
		}
		stage, err = os.MkdirTemp(releases, "cli-"+i.id+"-")
		if err != nil {
			return err
		}
		for name, file := range i.files {
			path := join(stage, name)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				return err
			}
			if err := os.WriteFile(path, file.bytes, file.mode); err != nil {
				return err
			}
		}
		if !i.intact(stage) {
			return errors.New("Failed to verify staged installation")
		}
		if i.agent != "" {
			if _, err := probeHost(c, true); err != nil {
				return err
			}
		}
		if err := os.Symlink(stage, stage+".current"); err != nil {
			return err
		}
	}
	for path, target := range links {
		if ok, err := linkMatches(path, target); err != nil {
			return err
		} else if ok {
			continue
		}
		dir := filepath.Dir(path)
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		if real, err := filepath.EvalSymlinks(dir); err != nil || real != dir {
			return errors.New("Unexpected installation directory")
		}
		if err := os.Symlink(target, path); err != nil {
			return err
		}
		created = append(created, path)
	}
	if stage != "" {
		if now, err := os.Readlink(current); now != active || err != nil && !os.IsNotExist(err) {
			return errors.New("Another installation changed the active release")
		}
		if err := os.Rename(stage+".current", current); err != nil {
			return err
		}
	}
	success = true
	if i.previous != "" {
		return nil
	}
	fmt.Println("Installed " + launcher)
	if i.agent != "" {
		fmt.Println("OpenSwarm skill at " + join(skill, "SKILL.md"))
	}
	return nil
}
