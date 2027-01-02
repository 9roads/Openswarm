package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

func (r *testRig) join(t *testing.T) *fixtureVM {
	t.Helper()
	b := must(r.vm.open("join"))
	check(t, r.p.withRegistration(r.p.completeJoin))
	return b.s.(*fixtureVM)
}

func TestRuntimeCacheRefusesUnsafeFilesBeforeSDKLoad(t *testing.T) {
	home := privateTemp(t)
	lib := filepath.Join(home, "lib", "v"+sdkVersion)
	check(t, os.MkdirAll(lib, 0755))
	file := filepath.Join(lib, ffiFilename())
	check(t, checkRuntimeCache(home))
	target := filepath.Join(home, "other")
	check(t, os.WriteFile(target, []byte("linked"), 0600))
	check(t, os.Link(target, file))
	refuses(t, checkRuntimeCache(home), "unsafe native")
	check(t, os.Remove(file))
	if runtime.GOOS != "windows" {
		check(t, os.Symlink(target, file))
		refuses(t, checkRuntimeCache(home), "unsafe native")
		check(t, os.Remove(file))
	}
	check(t, linkDirectory(privateTemp(t), filepath.Join(home, "bin")))
	refuses(t, checkRuntimeCache(home), "unsafe runtime")
}

func TestTenAgentsReuseOneBoot(t *testing.T) {
	r := newTestRig(t)
	const n = 10
	runs := make(chan string, n)
	var tasks sync.WaitGroup
	for i := range n {
		tasks.Go(func() {
			agent := r.p.registry
			agent.agent = newID()
			agent.profile = fmt.Sprintf("a%d", i)
			p, err := agent.register(r.info)
			if err != nil {
				t.Error(err)
				return
			}
			b, err := newVM(r.api, p).open("join")
			if err != nil {
				t.Error(err)
				return
			}
			if err = p.withRegistration(p.completeJoin); err != nil {
				t.Error(err)
				return
			}
			if !b.r.Prepared || b.r.Limits != defaults || b.r.Helpers != helperID() {
				t.Error("incomplete provisioning")
			}
			runs <- b.r.Run
		})
	}
	tasks.Wait()
	close(runs)
	if len(must(r.host.List(t.Context()))) != 1 || len(runs) != n {
		t.Fatal("mission was not shared")
	}
	state := must(r.vm.state())
	for id := range runs {
		if id == "" || id != state.Run {
			t.Fatal("new VM run on warm join")
		}
	}
}

func TestVMPolicyCheckedBeforeWake(t *testing.T) {
	for name, change := range map[string]func(object){
		"root":        func(s object) { s.obj("runtime")["user"] = "0:0" },
		"egress":      func(s object) { s.obj("network").obj("policy")["default_egress"] = "allow" },
		"dns":         func(s object) { s.obj("network").obj("dns")["rebind_protection"] = false },
		"mount":       func(s object) { s["mounts"] = []string{"/tmp"} },
		"environment": func(s object) { s["env"] = []string{"TOKEN"} },
		"timeout":     func(s object) { s.obj("lifecycle")["idle_timeout_secs"] = 3600 },
		"cpu":         func(s object) { s.obj("resources")["cpus"] = 12 },
		"disk":        func(s object) { s.obj("image").obj("Oci").obj("root_disk")["kind"] = "custom" },
		"missing":     func(s object) { delete(s, "security_profile") },
		"extra":       func(s object) { s["unexpected"] = nil },
	} {
		t.Run(name, func(t *testing.T) {
			r := newTestRig(t)
			s := r.join(t)
			cfg := s.state()
			cfg.Status = "stopped"
			change(cfg.Config.obj("spec"))
			check(t, s.save(cfg))
			if status := must(r.vm.status()); status.flag("verified") || status.str("status") != "stopped" {
				t.Error(status)
			}
			_, err := r.vm.open("wake")
			refuses(t, err, "policy mismatch")
			if s.state().Status != "stopped" {
				t.Fatal("unsafe disk was booted")
			}
		})
	}
}

func TestVMResumesOnlyAnIdleDisk(t *testing.T) {
	for _, why := range []string{"idle", "manual", "crash", "lifetime"} {
		t.Run(why, func(t *testing.T) {
			r := newTestRig(t)
			s := r.join(t)
			prev := must(r.vm.state())
			switch why {
			case "idle":
				check(t, s.set("stopped"))
			case "manual":
				r.api.token = ""
				if must(stopLocal(r.api, nil)).str("status") != "stopped" {
					t.Fatal("offline stop failed")
				}
			case "crash":
				check(t, s.set("crashed"))
			case "lifetime":
				cfg := s.state()
				cfg.Status = "stopped"
				cfg.Updated = cfg.Updated.Add(time.Duration(defaults.Lifetime) * time.Second)
				check(t, s.save(cfg))
			}
			if must(r.vm.status()).str("status") == "running" {
				t.Fatal("status woke a stopped disk")
			}
			b, err := r.vm.open("wake")
			if why != "idle" {
				refuses(t, err, "vm start")
				b, err = r.vm.open("start")
			}
			check(t, err)
			if b.r.ID != prev.ID || b.r.Run == prev.Run || !b.r.Prepared || b.r.Manual {
				t.Fatal("lost the original disk or reused the previous session")
			}
			prev.Started = b.r.Started
			_, err = r.vm.current(prev)
			refuses(t, err, "session changed")
		})
	}
}

func TestVMNeverReplacesMissingOrChangedDisks(t *testing.T) {
	for _, why := range []string{"missing", "replaced", "image", "runtime", "registration"} {
		t.Run(why, func(t *testing.T) {
			r := newTestRig(t)
			s := r.join(t)
			state := must(r.vm.state())
			switch why {
			case "missing":
				check(t, s.Destroy(t.Context()))
			case "replaced":
				cfg := s.state()
				cfg.ID = newID()
				check(t, s.save(cfg))
			case "image":
				state.Image = "different"
				check(t, save(r.vm.file, state))
			case "runtime":
				state.Tools["uv"] = "different"
				check(t, save(r.vm.file, state))
			case "registration":
				check(t, os.Remove(r.vm.file))
			}
			if _, err := r.vm.open("join"); err == nil {
				t.Fatal("lost registration was silently accepted")
			}
			if why == "missing" && exists(s.path()) {
				t.Fatal("another VM replaced the missing disk")
			}
			if why != "missing" && s.state().Status != "running" {
				t.Fatal("unrecognized VM was stopped")
			}
		})
	}
}

func TestOnlyOneRunningMissionAndExactOfflineStop(t *testing.T) {
	r := newTestRig(t)
	disk := r.join(t)
	other := must(r.p.register(exampleMission(r.api.origin, "other")))
	v := newVM(r.api, other)
	_, err := v.open("join")
	refuses(t, err, "another mission")
	_, err = stopLocal(r.api, map[string]string{"attempt": newID()})
	refuses(t, err, "specify")
	if disk.state().Status != "running" {
		t.Fatal("stopped unrelated mission")
	}
	agent := r.p.registry
	agent.profile = "test"
	agent.agent = newID()
	member := must(agent.register(r.info))
	id := testAttempt(t, member).str("id")
	if got := must(stopLocal(r.api, map[string]string{"attempt": id})); got.str("id") != disk.ID() {
		t.Fatal(got)
	}
	_, err = newVM(r.api, member).open("wake")
	refuses(t, err, "stopped manually")
	b := must(v.open("join"))
	if b.r.ID == disk.ID() {
		t.Fatal("disk reused across missions")
	}
	if got := must(stopLocal(r.api, nil)); got.str("id") != b.r.ID {
		t.Fatal("wrong running mission")
	}
}

func TestMissionDiskBudget(t *testing.T) {
	r := newTestRig(t)
	disk := r.join(t)
	if allocated, ok := must(r.vm.status())["allocatedBytes"]; !ok || allocated != nil {
		t.Fatal("an unavailable allocation must be reported as unknown")
	}
	if disk.state().Limits.Disk != 10 || disk.state().Config.obj("spec").obj("image").obj("Oci").obj("root_disk").integer("size_mib") != 10240 {
		t.Fatal("expected a 10 GiB managed mission disk")
	}
	must(stopLocal(r.api, nil))
	r.vm.confirm = func(string, string) error { return nil }
	must(r.vm.configure(map[string]string{"disk": "20GiB"}))
	if must(r.vm.open("start")).r.Limits.Disk != 20 {
		t.Fatal("replaced existing disk limits with the new default")
	}
}

func TestResourceChanges(t *testing.T) {
	for _, input := range []map[string]string{{"cpus": "0"}, {"cpus": "33"}, {"memory": "2GB"}, {"memory": "65GiB"}, {"disk": "9GiB"}, {"disk": "513GiB"}, {"disk": "1.5GiB"}} {
		if _, err := defaults.resized(input); err == nil {
			t.Error(input)
		}
	}
	r := newTestRig(t)
	s := r.join(t)
	_, err := r.vm.configure(map[string]string{"cpus": "1"})
	refuses(t, err, "stop this vm")
	must(stopLocal(r.api, nil))
	small := map[string]string{"cpus": "1", "memory": "2GiB"}
	if !must(r.vm.configure(small)).flag("changed") || must(r.vm.configure(small)).flag("changed") {
		t.Fatal("resize was not idempotent")
	}
	larger := map[string]string{"disk": "24GiB"}
	r.vm.confirm = func(id, prompt string) error {
		if id != s.ID() || !strings.Contains(prompt, "permanent") {
			t.Fatal(prompt)
		}
		return errors.New("cancelled")
	}
	_, err = r.vm.configure(larger)
	refuses(t, err, "cancelled")
	if s.state().Limits.Disk != defaults.Disk {
		t.Fatal("grew disk before confirmation")
	}
	r.vm.confirm = func(string, string) error {
		// Free the lifecycle lock during confirmation and reject stale proposals.
		must(r.vm.configure(map[string]string{"memory": "1GiB"}))
		return nil
	}
	_, err = r.vm.configure(larger)
	refuses(t, err, "changed during confirmation")
	r.vm.confirm = func(string, string) error { return nil }
	must(r.vm.configure(larger))
	if s.state().Limits.Disk != 24 || must(r.vm.state()).Limits != s.state().Limits {
		t.Fatal("disk and registration disagree")
	}
}

func TestInterruptedResize(t *testing.T) {
	for _, applied := range []bool{false, true} {
		r := newTestRig(t)
		s := r.join(t)
		must(stopLocal(r.api, nil))
		before := must(r.vm.state())
		next := before.Limits
		next.Memory = 2048
		before.Changes = &next
		check(t, save(r.vm.file, before))
		want := before.Limits
		if applied {
			want = next
			cfg := s.state()
			cfg.Limits = next
			cfg.Config = next.expected(s.name, false)
			check(t, s.save(cfg))
		}
		must(r.vm.status())
		if must(r.vm.state()).Changes == nil {
			t.Fatal("status mutated the journal")
		}
		current := must(r.vm.open("start")).r
		if current.Changes != nil || current.Limits != want {
			t.Fatal("failed to reconcile resize")
		}
	}
}

func TestRemovalRechecksDraftAndArchivesOnlyConfirmedDisk(t *testing.T) {
	for _, edit := range []int{0, 1, 2} {
		r := newTestRig(t)
		disk := r.join(t)
		check(t, disk.set("stopped"))
		confirmed, inspected := false, 0
		r.vm.confirm = func(id, _ string) error { confirmed = id == disk.ID(); return nil }
		result, err := r.vm.remove(disk.ID(), func([]object) error {
			inspected++
			if inspected == edit {
				return errors.New("private edits")
			}
			return nil
		})
		if edit > 0 {
			refuses(t, err, "private edits")
			if !exists(r.p.dir) || !exists(disk.path()) || confirmed != (edit == 2) || exists(filepath.Join(r.p.dir, "removal")) {
				t.Fatal("unsafe removal")
			}
		} else {
			check(t, err)
			if result.str("removed") == "" || !confirmed || inspected != 2 || exists(r.p.dir) || exists(disk.path()) || len(must(filepath.Glob(filepath.Join(r.p.root, "removed-*")))) != 1 {
				t.Fatal("incomplete removal")
			}
		}
	}
}

func TestLostRemovalReplyNeedsExactIntent(t *testing.T) {
	for _, change := range []string{"none", "run", "id", "workspace", "startedAt", "name", "missing"} {
		t.Run(change, func(t *testing.T) {
			r := newTestRig(t)
			disk := r.join(t)
			b := must(r.vm.state())
			marker := object{"id": b.ID, "name": disk.Name(), "workspace": r.p.record.ID, "run": b.Run, "startedAt": b.Started}
			if change != "none" {
				marker[change] = newID()
			}
			if change != "missing" {
				check(t, save(filepath.Join(r.p.dir, "removal"), marker))
			}
			check(t, disk.Destroy(t.Context()))
			_, err := r.vm.remove(b.ID, nil)
			if change == "none" {
				check(t, err)
				if exists(r.p.dir) {
					t.Fatal("not archived")
				}
			} else if err == nil || !exists(r.p.dir) {
				t.Fatal("archived a missing disk without matching confirmation")
			}
		})
	}
}

type timedOutStop struct {
	*fixtureVM
	next   msb.SandboxStatus
	killed bool
}

func (s *timedOutStop) Stop(context.Context, ...msb.StopOption) error {
	cfg := s.state()
	cfg.Updated = cfg.Updated.Add(time.Second)
	cfg.Status = s.next
	if err := s.save(cfg); err != nil {
		return err
	}
	return &msb.Error{Kind: msb.ErrSandboxStopTimedOut, Message: "timeout"}
}

func (s *timedOutStop) Kill(ctx context.Context, opts ...msb.KillOption) error {
	s.killed = true
	return s.fixtureVM.Kill(ctx, opts...)
}

func TestStopChecksIdentityAfterTimeout(t *testing.T) {
	for _, next := range []msb.SandboxStatus{"draining", "running", "stopped"} {
		r := newTestRig(t)
		s := &timedOutStop{fixtureVM: r.join(t), next: next}
		_, err := r.vm.powerOff(s, must(r.vm.state()))
		if next == "running" {
			refuses(t, err, "changed")
		} else {
			check(t, err)
		}
		if s.killed != (next == "draining") {
			t.Fatalf("forced shutdown after transition to %s", next)
		}
	}
}

func TestRefreshHelpersOnAnIdleSharedDisk(t *testing.T) {
	r := newTestRig(t)
	disk := r.join(t)
	before := must(r.vm.state())
	draft := filepath.Join(disk.path(), "work", "attempts", "draft")
	check(t, os.WriteFile(draft, []byte("private"), 0600))
	before.Helpers = digest([]byte("previous tools"))
	check(t, save(r.vm.file, before))
	if must(r.vm.status()).flag("verified") || must(r.vm.state()).Helpers != before.Helpers {
		t.Fatal("status accepted or changed stale tools")
	}
	other := r.p.registry
	other.agent, other.profile = newID(), "south"
	sibling := must(other.register(r.info))
	unlock := must(lock(filepath.Join(sibling.journal, "work")))
	_, err := r.vm.open("wake")
	unlock()
	refuses(t, err, "other agents")
	if must(r.vm.state()).Helpers != before.Helpers {
		t.Fatal("changed tools during another command")
	}
	operation := filepath.Join(sibling.journal, "operation")
	check(t, save(operation, object{"id": newID()}))
	_, err = r.vm.open("wake")
	refuses(t, err, "outstanding")
	check(t, os.Remove(operation))
	r.host.fault = "verify-helpers"
	_, err = r.vm.open("wake")
	refuses(t, err, "verify failed")
	if must(r.vm.state()).Prepared || disk.state().Status != "running" {
		t.Fatal("accepted a partial update or interrupted the VM")
	}
	r.host.fault = ""
	after := must(r.vm.open("wake")).r
	if !after.Prepared || after.Helpers != helperID() || before.ID != after.ID || before.Run != after.Run || string(must(os.ReadFile(draft))) != "private" {
		t.Fatal("update lost work or replaced the VM")
	}
}

func TestHelperRefreshPreservesRecoveryInspection(t *testing.T) {
	a := newGitFixture(t, "tracklets").actor(t)
	g, state := a.start(t, nil, "develop")
	putText(t, a.dir(g), "track.json", "partial")
	other := a.p.registry
	other.agent, other.profile = newID(), "south"
	sibling := must(other.register(exampleMission(a.api.origin, a.p.record.Slug)))
	check(t, sibling.completeJoin())
	vm := newVM(a.api, sibling)
	before := must(a.vm.state())
	before.Helpers = digest([]byte("older tools"))
	check(t, save(a.vm.file, before))
	id := newID()
	check(t, save(filepath.Join(a.p.journal, "operation"), object{"id": id, "command": "exec", "target": state.str("id")}))
	_, err := vm.open("start")
	refuses(t, err, a.p.location())
	must(stopLocal(a.api, nil))
	after := must(vm.open("start")).r
	if after.Run == before.Run || after.ID != before.ID || after.Helpers != helperID() {
		t.Fatal("expected a fresh boot with current helpers on the original disk")
	}
	a.command, a.attempt, a.args = "read", state.str("id"), []string{"track.json"}
	if got := must(a.dispatch()); got.str("text") != "partial" || must(a.p.operation()).str("id") != id {
		t.Fatal("lost draft inspection or operation", got)
	}
}
