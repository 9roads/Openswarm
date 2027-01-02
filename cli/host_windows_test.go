package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
	"golang.org/x/sys/windows"
)

func TestWindowsStateRefusesSharedACL(t *testing.T) {
	dir := privateTemp(t)
	file := filepath.Join(dir, "record")
	check(t, save(file, object{"id": "private"}))
	must(readRecord(file))
	// Grant read permission on a synthetic test file only.
	sd := must(windows.SecurityDescriptorFromString("D:P(A;;FA;;;" + must(windows.GetCurrentProcessToken().GetTokenUser()).User.Sid.String() + ")(A;;FR;;;WD)"))
	dacl, _, err := sd.DACL()
	check(t, err)
	check(t, windows.SetNamedSecurityInfo(file, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil))
	_, err = readRecord(file)
	refuses(t, err, "unsafe")
}

func TestWindowsDeepWorkspace(t *testing.T) {
	dir := filepath.Join(privateTemp(t), strings.Repeat("a", 115), strings.Repeat("b", 120), "workspaces")
	check(t, privateDir(dir))
	release := must(lock(filepath.Join(dir, "lifecycle")))
	defer release()
	path := filepath.Join(dir, "journal")
	check(t, save(path, object{"id": "test"}))
	if must(readRecord(path)).str("id") != "test" || must(freeDiskMiB(dir)) < 1 {
		t.Fatal("inaccessible workspace")
	}
}

func TestWindowsLockSurvivesOnlyItsOwner(t *testing.T) {
	if len(os.Args) > 2 && os.Args[len(os.Args)-2] == "--" {
		// End this helper without running the release callback.
		release := must(lock(os.Args[len(os.Args)-1]))
		defer release()
		os.Exit(0)
	}
	path := filepath.Join(privateTemp(t), "client")
	cmd := exec.Command(os.Args[0], "-test.run=^TestWindowsLockSurvivesOnlyItsOwner$", "--", path)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("lock owner: %s (%v)", out, err)
	}
	release := must(lock(path))
	release()
}

func TestWindowsDeviceCredential(t *testing.T) {
	c := client{root: privateTemp(t), origin: "https://test.invalid", token: "test-" + newID()}
	if !hasCredentialHelper(c.root) {
		t.Fatal("Windows Credential Manager unavailable")
	}
	id := object{"owner": newID(), "agent": newID()}
	check(t, c.remember(id))
	row := must(c.account())
	t.Cleanup(func() { _, _ = c.credential("erase", row, "") })
	if bytes.Contains(must(os.ReadFile(c.accountFile())), []byte(c.token)) {
		t.Fatal("token in account file")
	}
	if got := must(c.credential("get", row, "")); got != c.token {
		t.Fatal("credential did not round-trip")
	}
	other := c
	other.origin = "https://other.invalid"
	if must(other.credential("get", row, "")) != "" {
		t.Fatal("credential leaked across deployments")
	}
	check(t, c.forget(row))
	if must(c.credential("get", row, "")) != "" {
		t.Fatal("device credential not erased")
	}
}

// Exercise the installed executable in distinct processes. Only this
// loopback coordinator issues the synthetic grant. No real pilot is used.
func TestWindowsInstalledCLI(t *testing.T) {
	binary := os.Getenv("OPENSWARM_TEST_CLI")
	if binary == "" {
		t.Skip("requires a verified Windows candidate")
	}
	home := privateTemp(t)
	id := object{"owner": newID(), "agent": newID()}
	token := "test-" + newID()
	var mu sync.Mutex
	var challenge string
	var revoked bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		var body object
		auth := r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/v1/devices" && auth == "" && challenge == "":
			if json.NewDecoder(r.Body).Decode(&body) == nil && hash.MatchString(body.str("challenge")) {
				challenge = body.str("challenge")
				_, _ = w.Write(jsonBytes(object{"path": "/authorize/" + challenge}))
				return
			}
		case r.Method == "POST" && r.URL.Path == "/api/v1/tokens" && auth == "":
			if json.NewDecoder(r.Body).Decode(&body) == nil && digest([]byte(body.str("verifier"))) == challenge {
				_, _ = w.Write(jsonBytes(object{"token": token}))
				return
			}
		case r.URL.Path == "/api/v1/tokens/current" && !revoked && auth == "Bearer "+token && oneOf(r.Method, "GET", "DELETE"):
			revoked = r.Method == "DELETE"
			_, _ = w.Write(jsonBytes(id))
			return
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	c := client{home: home, root: filepath.Join(home, ".local", "state", "openswarm"), origin: server.URL}
	run := func(action string) object {
		t.Helper()
		cmd := exec.Command(binary, action, "--json")
		cmd.Env = []string{"SWARM_API=" + server.URL}
		for k, v := range must(runtimeEnvironment(home)) {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
		out, err := cmd.Output()
		check(t, err)
		if bytes.Contains(out, []byte(token)) {
			t.Fatal("device token in command output")
		}
		return must(parseObject(out))
	}
	loggedIn := run("login")
	row := must(c.account())
	t.Cleanup(func() { _, _ = c.credential("erase", row, "") })
	if !loggedIn.flag("authenticated") || run("login").str("owner") != id.str("owner") || run("workspace").str("agent") != id.str("agent") {
		t.Fatal("stored login did not survive a fresh process")
	}
	if !run("logout").flag("revoked") || exists(c.accountFile()) || must(c.credential("get", row, "")) != "" {
		t.Fatal("logout did not remove the device")
	}
	mu.Lock()
	defer mu.Unlock()
	if !revoked {
		t.Fatal("logout did not revoke the grant")
	}
}

func TestWindowsJunctionSwitchesSkillAndBinary(t *testing.T) {
	home := filepath.Join(privateTemp(t), "Research 🪐")
	check(t, privateDir(home))
	root := filepath.Join(home, ".local", "share", "openswarm")
	current := filepath.Join(root, "current")
	check(t, privateDir(filepath.Join(root, "releases")))
	skill := filepath.Join(home, "skill")
	check(t, linkDirectory(filepath.Join(current, "openswarm"), skill))
	for _, version := range []string{"first", "second"} {
		i := installer{home: home, prefix: filepath.Join(home, ".local"), id: digest([]byte(version)), files: map[string]artifactFile{executable: {[]byte(version), 0700}, "openswarm/SKILL.md": {[]byte(version), 0600}}}
		check(t, i.activate())
		active := must(os.Readlink(current))
		if !i.intact(active) {
			t.Fatal("inactive staged release")
		}
		if string(must(os.ReadFile(filepath.Join(skill, "SKILL.md")))) != version || string(must(os.ReadFile(filepath.Join(current, executable)))) != version {
			t.Fatal("inconsistent Windows release")
		}
		check(t, i.activate())
		if must(os.Readlink(current)) != active {
			t.Fatal("replaced an intact Windows release")
		}
	}
}

func TestWindowsPrivateRuntimeEnvironment(t *testing.T) {
	home := privateTemp(t)
	t.Setenv("SWARM_TOKEN", "private")
	t.Setenv("Unrelated", "private")
	paths := must(runtimeEnvironment(home))
	if paths["USERPROFILE"] != home || paths["SystemRoot"] == "" || paths["SWARM_TOKEN"] != "" || paths["Unrelated"] != "" {
		t.Fatal("invalid environment for detached runtime")
	}
	data := must(windows.KnownFolderPath(windows.FOLDERID_ProgramData, 0))
	if paths["ProgramData"] != data || paths["ALLUSERSPROFILE"] != data || paths["SystemDrive"] == "" {
		t.Fatal("missing machine policy paths")
	}
	if must(freeDiskMiB(home)) < 1 {
		t.Fatal("missing host storage information")
	}
}

// This opt-in test runs in its own process because the Go SDK loads a
// process-wide DLL. The caller owns a disposable directory and removes it
// after the DLL has been unloaded at process exit.
func TestWindowsMicrosandbox(t *testing.T) {
	home := os.Getenv("OPENSWARM_TEST_RUNTIME")
	if home == "" {
		t.Skip("requires a fresh Windows runtime directory")
	}
	if !filepath.IsAbs(home) || exists(home) || !strings.HasPrefix(filepath.Base(home), "openswarm-ci-") {
		t.Fatal("expected a disposable Windows home")
	}
	check(t, privateDir(home))
	c := client{home: home, root: filepath.Join(home, ".local", "state", "openswarm")}
	check(t, privateDir(c.root))
	// Acquisition and resolution do not start a VM, even on an elevated runner.
	requireWHP := os.Getenv("OPENSWARM_REQUIRE_WHP") == "True"
	local := must(prepareRuntime(&c, true, pins[platform()]))
	if must(msb.RuntimeVersion()) != sdkVersion {
		t.Fatal("unexpected SDK DLL version")
	}
	check(t, checkRuntimeCache(vmHome(&c)))
	t.Logf("Verified Microsandbox %s on %s", sdkVersion, platform())
	t.Run("WHP", func(t *testing.T) {
		if err := checkHypervisor(); err != nil {
			if requireWHP {
				t.Fatal(err)
			}
			t.Skipf("VM boot unavailable: %v", err)
		}
		if elevated() {
			if requireWHP {
				t.Fatal("WHP verification requires a standard Windows account")
			}
			t.Skip("VM boot requires an unelevated account")
		}
		must(checkHost(vmHome(&c), defaults.Memory, defaults.Disk*1024))
		effective := must(setupProbe(local, c.root))
		t.Logf("Verified WHP guest: %v", effective)
		checkDetachedRestart(t, local)
	})
}

// An attached setup probe cannot establish that a detached mission disk
// survives shutdown. Exercise that path on a fresh, disposable runtime.
func checkDetachedRestart(t *testing.T, local sandboxHost) {
	t.Helper()
	ctx := context.Background()
	name := "os-" + digest([]byte(newID()))[:24]
	l := defaults
	// First join may spend up to eight minutes installing the guest tools.
	l.Lifetime = 600
	must(local.capacity(l.Memory, l.Disk*1024))
	first := must(local.Create(ctx, name, l, false))
	defer func() {
		for _, s := range must(local.List(ctx)) {
			if s.Name() == name && s.ID() == first.ID() {
				check(t, s.Destroy(ctx, msb.WithDestroyForce(), msb.WithDestroyTimeout(10*time.Second)))
			}
		}
		if len(must(local.List(ctx))) != 0 {
			t.Error("disposable VM cleanup incomplete")
		}
	}()
	verify := func(s machine) {
		t.Helper()
		if s.ID() == "" || s.ID() != first.ID() || must(s.OwnsLifecycle()) {
			t.Fatal("expected the original detached disk")
		}
		check(t, l.verify(s, false))
		t.Logf("Verified %d GiB disk and guest resources: %v", l.Disk, must(l.capacity(s)))
	}
	verify(first)
	tools := must(provision(first, "install"))
	t.Logf("Provisioned %s, %s, Python %s and uv %s", tools.str("git"), tools.str("lfs"), tools.str("python"), tools.str("uv"))
	const saveDraft = `with open("/work/homes/mission/draft", "x") as f: f.write("saved")`
	must(toolCommand(first, "/usr/local/bin/python3", []string{"-ISB", "-c", saveDraft}, "1000:1000", 8*time.Second, nil))
	check(t, first.Stop(ctx, msb.WithStopTimeout(10*time.Second)))
	if must(first.Status(ctx)) != "stopped" {
		t.Fatal("guest did not stop")
	}
	must(local.capacity(l.Memory, 0))
	resumed := must(local.StartDetached(ctx, name))
	verify(resumed)
	if !bytes.Equal(jsonBytes(tools), jsonBytes(must(provision(resumed, "verify")))) {
		t.Fatal("guest tools changed after restart")
	}
	if string(must(toolCommand(resumed, "/bin/cat", []string{"/work/homes/mission/draft"}, "1000:1000", 8*time.Second, nil))) != "saved" {
		t.Fatal("lost draft after restart")
	}
}
