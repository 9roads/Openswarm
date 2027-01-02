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

func TestWindowsSparseAllocation(t *testing.T) {
	home, outside := privateTemp(t), privateTemp(t)
	dir := filepath.Join(home, "mission")
	check(t, privateDir(dir))
	disk := filepath.Join(dir, "disk")
	f := must(os.Create(disk))
	defer f.Close()
	var returned uint32
	check(t, windows.DeviceIoControl(windows.Handle(f.Fd()), windows.FSCTL_SET_SPARSE, nil, 0, nil, 0, &returned, nil))
	must(f.WriteAt([]byte{1}, 32*MiB-1))
	check(t, f.Sync())
	check(t, f.Close())
	first := windowsAllocation(home, dir)
	if first == nil || *first == 0 || *first >= MiB {
		t.Fatal("expected only the written region of a sparse file")
	}
	check(t, os.Link(disk, filepath.Join(dir, "second-link")))
	check(t, os.WriteFile(filepath.Join(outside, "unrelated"), make([]byte, MiB), 0600))
	check(t, linkDirectory(outside, filepath.Join(dir, "junction")))
	if next := windowsAllocation(home, dir); next == nil || *next != *first || windowsAllocation(home, outside) != nil {
		t.Fatal("counted an unrelated file or the same allocation twice")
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
	checkInstalledCLI(t, binary, privateTemp(t), "", nil)
}

func checkInstalledCLI(t *testing.T, binary, home, git string, local sandboxHost) {
	t.Helper()
	resolved, err := resolveLauncher(binary)
	check(t, err)
	current := filepath.Dir(filepath.Dir(binary))
	active := must(os.Readlink(current))
	if resolved != filepath.Join(active, executable) {
		t.Fatal("expected the launcher to resolve into an installed release")
	}
	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	defer server.Close()
	var info object
	if local != nil {
		info = serveInstructions(t, mux, git, server.URL)
	}
	second := newID()
	id := object{"owner": newID(), "agent": newID()}
	token := "test-" + newID()
	var mu sync.Mutex
	var challenge string
	var revoked bool
	mux.HandleFunc("/api/v1/", func(w http.ResponseWriter, r *http.Request) {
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
		case info != nil && auth == "Bearer "+token && !revoked && r.Method == "GET" && r.URL.Path == "/api/v1/missions/sample":
			_, _ = w.Write(jsonBytes(info))
			return
		case info != nil && auth == "Bearer "+token && !revoked && r.Method == "POST" && r.URL.Path == "/api/v1/agents":
			if json.NewDecoder(r.Body).Decode(&body) == nil && body.str("profile") == "second" {
				_, _ = w.Write(jsonBytes(object{"owner": id["owner"], "device": id["agent"], "agents": []any{object{"profile": "second", "agent": second}}}))
				return
			}
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusBadRequest)
	})
	c := client{home: home, root: filepath.Join(home, ".local", "state", "openswarm"), origin: server.URL}
	run := func(args ...string) object {
		t.Helper()
		cmd := exec.Command(binary, append(args, "--json")...)
		cmd.Env = []string{"SWARM_API=" + server.URL}
		for k, v := range must(runtimeEnvironment(home)) {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
		var diagnostics bytes.Buffer
		cmd.Stderr = &diagnostics
		out, err := cmd.Output()
		if bytes.Contains(out, []byte(token)) || bytes.Contains(diagnostics.Bytes(), []byte(token)) {
			t.Fatal("device token in command output")
		}
		if err != nil {
			t.Fatalf("openswarm %v: %s %s (%v)", args, out, &diagnostics, err)
		}
		return must(parseObject(out))
	}
	loggedIn := run("login")
	row := must(c.account())
	t.Cleanup(func() { _, _ = c.credential("erase", row, "") })
	if !loggedIn.flag("authenticated") || run("login").str("owner") != id.str("owner") || run("workspace").str("agent") != id.str("agent") {
		t.Fatal("stored login did not survive a fresh process")
	}
	if local != nil {
		if run("doctor").str("sdk") != sdkVersion {
			t.Fatal("the installed CLI did not resolve the pinned SDK")
		}
		checkInstalledMission(t, local, run, info.str("instructions"))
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
		if must(resolveLauncher(filepath.Join(current, executable))) != filepath.Join(active, executable) {
			t.Fatal("launcher did not resolve to the active Windows release")
		}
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
	binary := os.Getenv("OPENSWARM_TEST_CLI")
	git, gitErr := exec.LookPath("git")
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
		check(t, gitErr)
		if !filepath.IsAbs(binary) {
			t.Fatal("expected a verified Windows candidate")
		}
		checkInstalledCLI(t, binary, home, git, local)
	})
}

// Serve just one synthetic, instructions-only commit over the Git protocol.
// Git on the CI worker stands in for WalGit. Participants only use guest Git.
func serveInstructions(t *testing.T, mux *http.ServeMux, git, origin string) object {
	t.Helper()
	dir := privateTemp(t)
	command := func(args ...string) *exec.Cmd {
		cmd := exec.Command(git, args...)
		cmd.Dir = dir
		cmd.Env = append(gitEnv(), "GIT_PROTOCOL=version=2")
		return cmd
	}
	must(command("init", "--template=", "--object-format=sha1", "-b", "main").Output())
	check(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("Disposable mission\n"), 0600))
	must(command("add", "README.md").Output())
	must(command("-c", "user.name=OpenSwarm", "-c", "user.email=ci@example.invalid", "commit", "-m", "Instructions").Output())
	tip := strings.TrimSpace(string(must(command("rev-parse", "HEAD").Output())))
	mux.HandleFunc("/openswarm/sample.git/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Git-Protocol") != "version=2" {
			t.Error("unexpected Git request or credential")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		args := []string{"upload-pack", "--stateless-rpc"}
		kind := "result"
		switch {
		case r.Method == "GET" && r.URL.RequestURI() == "/openswarm/sample.git/info/refs?service=git-upload-pack":
			args = append(args, "--advertise-refs")
			kind = "advertisement"
		case r.Method == "POST" && r.URL.Path == "/openswarm/sample.git/git-upload-pack":
		default:
			w.WriteHeader(http.StatusNotFound)
			return
		}
		cmd := command(append(args, ".")...)
		cmd.Stdin = http.MaxBytesReader(w, r.Body, 65536)
		out, err := cmd.Output()
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/x-git-upload-pack-"+kind)
		_, _ = w.Write(out)
	})
	return exampleMission(origin, "sample").merge(object{"instructions": tip, "repo": "openswarm/sample", "url": origin + "/openswarm/sample.git"})
}

// Each command exits before the next starts. A single SDK handle cannot
// establish that another process can attach to the same detached disk.
func checkInstalledMission(t *testing.T, local sandboxHost, run func(...string) object, tip string) {
	t.Helper()
	ctx := context.Background()
	if len(must(local.List(ctx))) != 0 {
		t.Fatal("expected a fresh disposable runtime")
	}
	// TestWindowsMicrosandbox created a new private home solely for this test.
	defer func() {
		for _, s := range must(local.List(ctx)) {
			check(t, s.Destroy(ctx, msb.WithDestroyForce(), msb.WithDestroyTimeout(10*time.Second)))
		}
		if len(must(local.List(ctx))) != 0 {
			t.Error("disposable VM cleanup incomplete")
		}
	}()
	joined := run("join", "sample")
	if joined.flag("existing") || joined.str("instructions") != tip {
		t.Fatal("first join did not fetch the instructions")
	}
	status := run("vm", "status")
	verify := func(current object) machine {
		t.Helper()
		s := must(local.Get(ctx, current.str("name")))
		if s.ID() == "" || s.ID() != status.str("id") || must(s.OwnsLifecycle()) || !current.flag("verified") || !current.flag("provisioned") || current.str("status") != "running" {
			t.Fatal("expected the original detached disk and verified tools")
		}
		check(t, defaults.verify(s, false))
		if current.integer("allocatedBytes") <= 0 {
			t.Fatal("missing host allocation for the mission VM")
		}
		t.Logf("Verified %d GiB disk and guest resources: %v, NTFS allocatedBytes=%d", defaults.Disk, must(defaults.capacity(s)), current.integer("allocatedBytes"))
		return s
	}
	first := verify(status)
	tools := status.obj("tools")
	t.Logf("Provisioned %s, %s, Python %s and uv %s", tools.str("git"), tools.str("lfs"), tools.str("python"), tools.str("uv"))
	if !run("--agent", "second", "join", "sample").flag("existing") || len(must(local.List(ctx))) != 1 {
		t.Fatal("second agent did not reuse the existing workspace")
	}
	const saveDraft = `with open("/work/homes/mission/draft", "x") as f: f.write("saved")`
	must(toolCommand(first, "/usr/local/bin/python3", []string{"-ISB", "-c", saveDraft}, "1000:1000", 8*time.Second, nil))
	if run("vm", "stop").str("status") != "stopped" || must(first.Status(ctx)) != "stopped" {
		t.Fatal("guest did not stop")
	}
	restarted := run("vm", "start")
	resumed := verify(restarted)
	if !bytes.Equal(jsonBytes(tools), jsonBytes(restarted.obj("tools"))) {
		t.Fatal("guest tools changed after restart")
	}
	if string(must(toolCommand(resumed, "/bin/cat", []string{"/work/homes/mission/draft"}, "1000:1000", 8*time.Second, nil))) != "saved" {
		t.Fatal("lost draft after restart")
	}
	if run("mission", "readme").str("text") != "Disposable mission\n" {
		t.Fatal("mission instructions changed after restart")
	}
	t.Log("The installed CLI joined with two agents and recovered the mission and draft after restart.")
}
