package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func refuses(t *testing.T, err error, reason string) {
	t.Helper()
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(reason)) {
		t.Fatalf("expected rejection containing %q, got %v", reason, err)
	}
}

func privateTemp(t *testing.T) string {
	t.Helper()
	dir := must(filepath.EvalSymlinks(t.TempDir()))
	dir = filepath.Join(dir, "private")
	check(t, privateDir(dir))
	return dir
}

func exampleMission(origin, slug string) object {
	return object{"slug": slug, "instructions": strings.Repeat("a", 40), "url": origin + "/" + slug + ".git", "repo": slug, "guest": object{"workspace": true, "exec": true, "run": true}}
}

func testRegistry(t *testing.T) registry {
	return registry{root: privateTemp(t), origin: "https://test.invalid", owner: newID(), agent: newID()}
}

func testAttempt(t *testing.T, p *project) object {
	t.Helper()
	s := object{"id": newID(), "workspace": p.record.ID, "agent": p.agent, "generation": 1, "base": nil, "ready": true}
	check(t, save(p.path(s.str("id")), s))
	return s
}

// One temporary coordinator, account, device and registered mission. No test
// reaches the installed CLI, system keyring, participant disk or real server.
type testRig struct {
	*participant
	mux  *http.ServeMux
	host *fixtureHost
}

func newTestRig(t *testing.T) *testRig {
	t.Helper()
	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	r := testRegistry(t)
	r.origin = server.URL
	info := exampleMission(r.origin, "sample")
	p := must(r.register(info))
	host := &fixtureHost{base: privateTemp(t), helpers: must(os.Getwd())}
	c := &client{root: r.root, home: privateTemp(t), origin: r.origin, token: "test-device", developer: true, connect: func(*client, bool) (sandboxHost, error) { return host, nil }}
	check(t, privateDir(vmHome(c)))
	a := &participant{invocation: invocation{flags: map[string]string{}}, api: c, p: p, info: info, path: "/missions/sample", vm: newVM(c, p)}
	return &testRig{a, mux, host}
}

func (r *testRig) handle(path string, handler http.HandlerFunc) {
	r.mux.HandleFunc("/api/v1"+r.path+path, handler)
}

func (r *testRig) reply(path string, status int, result object) {
	r.handle(path, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write(jsonBytes(result))
	})
}

func TestAgentWorkspaces(t *testing.T) {
	r := testRegistry(t)
	info := exampleMission(r.origin, "sky")
	main := must(r.register(info))
	check(t, main.completeJoin())
	if !must(main.joined()) {
		t.Fatal("owner join missing")
	}
	s := testAttempt(t, main)
	r.profile = "north"
	r.agent = newID()
	north := must(r.register(info))
	if north.dir != main.dir || north.record != main.record || north.journal == main.journal || must(north.joined()) {
		t.Fatal("a new agent should share the disk only")
	}
	if len(must(north.attempts())) != 0 {
		t.Fatal("inherited an attempt")
	}
	check(t, north.completeJoin())
	check(t, save(r.preference(), north.record.Name))
	n := testAttempt(t, north)
	id := n.str("id")
	check(t, save(north.path(id)+".note", "repeat scan"))
	if must(north.choose("")).str("id") != id || must(main.choose("")).str("id") != s.str("id") {
		t.Fatal("agents overwrote one another")
	}
	if got := must(main.selected(must(main.all(false)))); got != "" {
		t.Fatal("owner inherited default")
	}
	if got := must(r.selected(must(r.all(false)))); got != "sky" {
		t.Fatalf("default = %q", got)
	}
	r.agent = newID()
	replacement := must(r.resolve("sky", "", false))
	_, err := replacement.choose(id)
	refuses(t, err, "another device")
	view := must(parseObject(jsonBytes(must(r.list()))))
	item := asObject(asObject(view.list("workspaces")[0]).list("attempts")[0])
	if item.flag("activeAgent") || item.str("handoff") != "repeat scan" {
		t.Fatal(item)
	}
	for _, change := range []func(*registry){func(other *registry) { other.owner = newID() }, func(other *registry) { other.origin = "https://another.invalid" }, func(other *registry) { other.profile = "south" }} {
		other := r
		change(&other)
		if len(must(other.all(false))) != 0 {
			t.Fatal("cross-account or cross-agent registration")
		}
	}
}

func TestConcurrentAgentRegistration(t *testing.T) {
	r := testRegistry(t)
	info := exampleMission(r.origin, "sky")
	const count = 10
	names := make(chan string, count)
	var group sync.WaitGroup
	for i := range count {
		group.Go(func() {
			agent := r
			agent.agent = newID()
			agent.profile = fmt.Sprintf("profile-%d", i)
			p, err := agent.register(info)
			if err == nil {
				err = p.withRegistration(p.completeJoin)
			}
			if err != nil {
				t.Error(err)
				return
			}
			names <- p.record.Name
		})
	}
	group.Wait()
	close(names)
	rows := must(r.all(false))
	if len(rows) != 1 || len(must(rows[0].members())) != count+1 || len(names) != count {
		t.Fatal("missing or duplicate workspace")
	}
	for name := range names {
		if name != rows[0].record.Name {
			t.Fatal("created a second disk")
		}
	}
}

func TestExplicitSelectionAndBindings(t *testing.T) {
	r := testRegistry(t)
	first := must(r.register(exampleMission(r.origin, "first")))
	second := must(r.register(exampleMission(r.origin, "second")))
	check(t, save(r.preference(), second.record.Name))
	id := testAttempt(t, first).str("id")
	if must(r.resolve("", id, false)).record != first.record {
		t.Fatal("default overrode explicit attempt")
	}
	_, err := r.resolve("second", id, false)
	refuses(t, err, "conflicting")
	_, err = r.resolve("", newID(), false)
	refuses(t, err, "unknown")
	testAttempt(t, first)
	_, err = first.choose("")
	refuses(t, err, "select --attempt")
	s := must(first.choose(id))
	for _, change := range []object{{"id": newID()}, {"agent": "bad"}, {"generation": -1}, {"workspace": second.record.ID}, {"base": "main"}} {
		check(t, save(first.path(id), must(parseObject(jsonBytes(s))).merge(change)))
		_, err = first.state(id)
		refuses(t, err, "registration changed")
	}
}

func TestRegistryRefusesRedirectedOrPublicState(t *testing.T) {
	r := testRegistry(t)
	target := privateTemp(t)
	check(t, linkDirectory(target, filepath.Join(r.root, "workspaces")))
	_, err := r.register(exampleMission(r.origin, "test"))
	refuses(t, err, "private")
	if len(must(os.ReadDir(target))) != 0 {
		t.Fatal("wrote through a redirected parent")
	}
	f := filepath.Join(target, "private")
	check(t, save(f, object{"a": "ok"}))
	check(t, os.Link(f, f+".other"))
	_, err = readRecord(f)
	refuses(t, err, "unsafe")
	check(t, os.Remove(f+".other"))
	if runtime.GOOS == "windows" {
		return
	} // The Windows suite checks ACLs and reparse points.
	link := f + ".link"
	check(t, os.Symlink(f, link))
	_, err = readRecord(link)
	refuses(t, err, "unsafe")
	check(t, os.Chmod(f, 0644))
	_, err = readRecord(f)
	refuses(t, err, "unsafe")
}

func TestLocksRefuseLiveOwnersAndRecoverDeadOwners(t *testing.T) {
	file := filepath.Join(privateTemp(t), "lease")
	first := must(lock(file))
	if _, err := lock(file); !errors.Is(err, busy) {
		t.Fatal(err)
	}
	first()
	if runtime.GOOS != "windows" {
		check(t, os.Mkdir(file, 0700))
		marker := "2147483647-" + newID()
		check(t, os.WriteFile(filepath.Join(file, marker), nil, 0600))
	}
	second := must(lock(file))
	defer second()
	first()
	if _, err := lock(file); !errors.Is(err, busy) {
		t.Fatal("old owner unlocked replacement")
	}
}
