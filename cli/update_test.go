package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstructionsBelongToOneAgentAndMission(t *testing.T) {
	r := newTestRig(t)
	r.command = "decide"
	refuses(t, r.checkUpdates(r.info), "instructions")
	check(t, save(r.instructionsFile(), r.info.pick("instructions")))
	check(t, r.checkUpdates(r.info))
	other := *r.p
	other.agent = newID()
	a := *r.participant
	a.p = &other
	refuses(t, a.checkUpdates(r.info), "instructions")
	r.info["instructions"] = strings.Repeat("b", 40)
	for _, cmd := range []string{"decide", "start", "resume", "exec", "run", "write", "patch", "edit", "push", "squash", "artifact add", "lfs pull"} {
		r.command = cmd
		refuses(t, r.checkUpdates(r.info), "instructions")
	}
	for _, cmd := range []string{"mission readme", "join", "status", "heartbeat", "handoff", "release", "recover", "read", "ls", "diff", "vm start"} {
		r.command = cmd
		check(t, r.checkUpdates(r.info))
	}
	r.command = "start"
	r.reply("", 200, r.info)
	_, err := r.refresh()
	refuses(t, err, "instructions")
}

func TestUpdateRefusesUnsafeDownloads(t *testing.T) {
	for _, fault := range []string{"redirect", "corrupt", "path"} {
		t.Run(fault, func(t *testing.T) {
			home := privateTemp(t)
			root := filepath.Join(home, ".local", "share", "openswarm")
			dir := filepath.Join(root, "releases", "previous")
			check(t, privateDir(dir))
			current := filepath.Join(root, "current")
			check(t, linkDirectory(dir, current))
			id := digest([]byte("expected"))
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
				if q.Header.Get("Authorization") != "" || q.Header.Get("X-OpenSwarm-Agent") != "" {
					t.Error("credential leak")
				}
				switch q.URL.Path {
				case "/openswarm/current.json":
					if fault == "redirect" {
						http.Redirect(w, q, "/elsewhere", 302)
						return
					}
					if fault == "path" {
						_, _ = w.Write(jsonBytes(object{"release": "../other"}))
						return
					}
					_, _ = w.Write(jsonBytes(object{"release": id}))
				default:
					if !strings.HasPrefix(q.URL.Path, "/openswarm/"+id+"/") {
						t.Error("unexpected download", q.URL.Path)
					}
					_, _ = w.Write([]byte("corrupt"))
				}
			}))
			defer server.Close()
			c := client{home: home, origin: server.URL, agent: newID(), token: "private"}
			_, err := c.downloadRelease(dir, digest(nil), false)
			if err == nil || must(os.Readlink(current)) != dir || len(must(os.ReadDir(filepath.Dir(dir)))) != 1 {
				t.Fatal("unsafe update", err)
			}
		})
	}
}

func TestOnlyReadingVerifiedInstructionsUnlocksDecide(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	r := newTestRig(t)
	r.path = "/missions/tracklets"
	r.reply("", 200, f.info)
	r.reply("/explore", 200, object{"research": object{"exploration": object{"probability": 0}}})
	r.mux.HandleFunc("/api/v1/tokens/current", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(jsonBytes(object{"owner": r.p.owner, "agent": r.p.agent}))
	})
	t.Setenv("HOME", r.api.home)
	t.Setenv("SWARM_API", r.api.origin)
	t.Setenv("SWARM_TOKEN", r.api.token)
	run := func(args ...string) (object, error) {
		return dispatch(must(parseArgs(args)), r.api.connect)
	}
	must(run("join", "tracklets"))
	tip := strings.Repeat("b", 40)
	r.reply("/contributions/"+tip, 200, object{})
	for _, cmd := range []string{"read", "ls"} {
		_, err := run("--source", tip, cmd, "track.json")
		refuses(t, err, "instructions")
	}
	_, err := run("decide")
	refuses(t, err, "instructions")
	f.fault.Store("redirect")
	if _, err = run("mission", "readme"); err == nil {
		t.Fatal("read an unverified README")
	}
	_, err = run("decide")
	refuses(t, err, "instructions")
	f.fault.Store("")
	output := must(os.CreateTemp(privateTemp(t), "readme"))
	stdout := os.Stdout
	defer func() { os.Stdout = stdout }()
	os.Stdout = output
	check(t, output.Close())
	for _, args := range [][]string{{"mission", "readme"}, {"mission", "readme", "--json"}} {
		_, err = run(args...)
		refuses(t, err, "write")
		_, err = run("decide")
		refuses(t, err, "instructions")
	}
	os.Stdout = must(os.Create(output.Name()))
	must(run("mission", "readme", "--json"))
	check(t, os.Stdout.Close())
	os.Stdout = stdout
	if got := must(parseObject(must(os.ReadFile(output.Name())))); got.str("instructions") != f.info.str("instructions") || got.str("text") == "" {
		t.Fatal("missing verified README")
	}
	if must(run("decide")).str("key") == "" {
		t.Fatal("missing decision")
	}
}

func TestConcurrentReleaseActivation(t *testing.T) {
	home := privateTemp(t)
	i := installer{home: home, prefix: filepath.Join(home, ".local"), id: digest([]byte("next")), files: map[string]artifactFile{executable: {[]byte("trusted"), 0700}}}
	root := filepath.Join(i.prefix, "share", "openswarm")
	current := filepath.Join(root, "current")
	i.previous = filepath.Join(root, "releases", "old")
	check(t, privateDir(i.previous))
	check(t, linkDirectory(i.previous, current))
	result := make(chan error, 2)
	for range 2 {
		go func() { result <- i.activate() }()
	}
	for range 2 {
		check(t, <-result)
	}
	winner := must(os.Readlink(current))
	if !i.intact(winner) || len(must(os.ReadDir(filepath.Dir(winner)))) != 2 {
		t.Fatal("did not share the verified release")
	}
	i.id = digest([]byte("different"))
	refuses(t, i.activate(), "another installation")
	if must(os.Readlink(current)) != winner {
		t.Fatal("overwrote a different release")
	}
}

func TestUpdateRefusesIncompatibleGuest(t *testing.T) {
	manifest := jsonBytes(object{"version": 2, "cli": version, "sdk": sdkVersion, "pilot": false, "guest": digest([]byte("different runtime"))})
	guide := []byte(digest(manifest) + "  manifest.json\n")
	id := digest(guide)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		switch q.URL.Path {
		case "/openswarm/current.json":
			_, _ = w.Write(jsonBytes(object{"release": id}))
		case "/openswarm/" + id + "/join.txt":
			_, _ = w.Write(guide)
		case "/openswarm/" + id + "/manifest.json":
			_, _ = w.Write(manifest)
		default:
			t.Error("attempted to download incompatible assets", q.URL.Path)
		}
	}))
	defer server.Close()
	c := client{home: privateTemp(t), origin: server.URL}
	_, err := c.downloadRelease("previous", digest(nil), false)
	refuses(t, err, "guest runtime changed")
}
