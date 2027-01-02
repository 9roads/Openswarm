package main

// Exercise stock Git over the production bridge using only the reviewed
// instructions and synthetic records. No coordinator or VM is needed.
import (
	"bytes"
	"encoding/binary"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

type gitFixture struct {
	info           object
	remote, ticket string
	pushes         atomic.Int32
	fault          atomic.Value
}

func gitEnv() []string {
	return []string{"PATH=" + os.Getenv("PATH"), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_LFS_SKIP_SMUDGE=1"}
}

func stock(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("/usr/bin/git", args...)
	cmd.Dir = dir
	cmd.Env = gitEnv()
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s (%v)", args, output, err)
	}
	return strings.TrimSpace(string(output))
}

func newGitFixture(t *testing.T, slug string) *gitFixture {
	if runtime.GOOS == "windows" {
		t.Skip("Uses the POSIX stock Git and Python guest fixture on macOS and Linux")
	}
	t.Helper()
	server := newTestRig(t)
	temp := privateTemp(t)
	project := filepath.Join(temp, "openswarm")
	check(t, os.Mkdir(project, 0700))
	cmd := exec.Command("sh", "scripts/make-instructions.sh", project, slug)
	cmd.Dir = ".."
	cmd.Env = gitEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	name := "openswarm/" + slug
	info := exampleMission(server.api.origin, slug)
	info.merge(object{"repo": name, "url": server.api.origin + "/" + name + ".git", "instructions": strings.Fields(string(out))[1], "files": []any{"swarm.json", "track.json"}, "draft": object{"track.json": object{"ids": []any{}}}})
	if slug == "beyond-neptune" {
		info.merge(object{"filePolicy": object{"version": 1, "digest": policyDigest}, "files": []any{"swarm.json"}, "draft": object{}})
	}
	f := &gitFixture{info: info, remote: filepath.Join(temp, name+".git"), ticket: "fixture." + newID()}
	f.fault.Store("")
	server.mux.HandleFunc("/openswarm/", func(w http.ResponseWriter, q *http.Request) {
		push := strings.Contains(q.URL.RequestURI(), "git-receive-pack")
		want := ""
		if push {
			want = "Bearer " + f.ticket
		}
		if q.Header.Get("Authorization") != want {
			t.Error("wrong credential on Git request")
		}
		sending := push && q.Method == "POST"
		if sending {
			f.pushes.Add(1)
		}
		if f.fault.Load() == "redirect" {
			http.Redirect(w, q, "/elsewhere", 302)
			return
		}
		data, err := bounded(q.Body, 8*MiB)
		if err != nil {
			t.Error(err)
			return
		}
		cmd := exec.Command("/usr/bin/git", "http-backend")
		cmd.Env = append(gitEnv(), "GIT_HTTP_EXPORT_ALL=1", "GIT_PROJECT_ROOT="+temp, "REMOTE_USER=fixture",
			"PATH_INFO="+q.URL.Path, "QUERY_STRING="+q.URL.RawQuery, "REQUEST_METHOD="+q.Method,
			fmt.Sprintf("CONTENT_LENGTH=%d", len(data)), "CONTENT_TYPE="+q.Header.Get("Content-Type"), "HTTP_GIT_PROTOCOL="+q.Header.Get("Git-Protocol"))
		cmd.Stdin = bytes.NewReader(data)
		res, err := cmd.Output()
		if err != nil {
			t.Error(err)
			return
		}
		header, body, ok := bytes.Cut(res, []byte("\r\n\r\n"))
		if !ok {
			t.Error("no Git response header")
			return
		}
		for _, line := range strings.Split(string(header), "\r\n") {
			if v, ok := strings.CutPrefix(line, "Content-Type: "); ok {
				w.Header().Set("Content-Type", v)
			}
		}
		if sending && f.fault.Load() == "drop" {
			panic(http.ErrAbortHandler)
		}
		if push && f.fault.Load() == "reflect" {
			body = []byte(f.ticket)
		}
		w.Header().Set("X-Private", f.ticket)
		_, _ = w.Write(body)
	})
	return f
}

type gitActor struct {
	*testRig
	b    *session
	main *gitRepo
	root string
}

func (f *gitFixture) actor(t *testing.T) *gitActor {
	t.Helper()
	r := newTestRig(t)
	r.info = f.info
	disk := r.join(t)
	b := must(r.vm.open("wake"))
	main := r.git(b, "", "")
	must(main.join("Field Team"))
	return &gitActor{r, b, main, disk.path()}
}

func (a *gitActor) dir(g *gitRepo) string { return testPath(a.root, g.guest.root) }

func (a *gitActor) start(t *testing.T, base any, activity string) (*gitRepo, object) {
	t.Helper()
	s := testAttempt(t, a.p).merge(object{"outcome": "active", "scope": "toy-01", "base": base, "activity": activity})
	g := a.git(a.b, s.str("id"), "")
	if _, err := g.worktree(s); err != nil {
		t.Fatal(err)
	}
	return g, s
}

func (a *gitActor) commit(t *testing.T, g *gitRepo) string {
	t.Helper()
	dir := a.dir(g)
	stock(t, dir, "add", "-A")
	stock(t, dir, "commit", "-qm", "Reviewed fixture")
	return must(g.head())
}

func putText(t *testing.T, root, name, text string) {
	t.Helper()
	file := filepath.Join(root, name)
	check(t, os.MkdirAll(filepath.Dir(file), 0700))
	check(t, os.WriteFile(file, []byte(text), 0600))
}

func gitRequest(lines ...string) []byte {
	var b bytes.Buffer
	for _, line := range lines {
		fmt.Fprintf(&b, "%04x%s\n", len(line)+5, line)
	}
	b.WriteString("0000")
	return b.Bytes()
}

func TestGitDiscoveryAndFetchAreScopedToOnePublishedTip(t *testing.T) {
	tip := strings.Repeat("a", 40)
	ref := "refs/swarm/c/" + tip
	// Stock Git can request several prefixes during discovery. Only the
	// publication selected by the host should reach the server.
	discovery := gitRequest("command=ls-refs", "ref-prefix "+ref, "ref-prefix refs/heads/")
	body := must(fetchBody(discovery, true, tip, ref))
	if got := must(packets(body)); len(got) != 2 || got[0] != "command=ls-refs" || got[1] != "ref-prefix "+ref {
		t.Fatal(got)
	}
	if _, err := fetchBody(gitRequest("command=ls-refs", "ref-prefix refs/heads/"), true, tip, ref); err == nil {
		t.Fatal("accepted discovery for another ref")
	}
	want := "want " + tip
	fetch := gitRequest("command=fetch", want, "deepen 1", "done")
	if !bytes.Equal(must(fetchBody(fetch, false, tip, ref)), fetch) {
		t.Fatal("changed the shallow fetch")
	}
	for _, request := range [][]byte{
		gitRequest("command=fetch", want, "done"),
		gitRequest("command=fetch", want, "deepen 2", "done"),
		gitRequest("command=fetch", want, "want "+strings.Repeat("b", 40), "deepen 1", "done"),
		fetch[:len(fetch)-1],
	} {
		if _, err := fetchBody(request, false, tip, ref); err == nil {
			t.Fatal("accepted an unscoped or incomplete request")
		}
	}
}

func TestGitGrantCoversOneCreationWithABoundedPack(t *testing.T) {
	tip := strings.Repeat("a", 40)
	ref := "refs/swarm/c/" + tip
	zero := strings.Repeat("0", 40)
	request := func(base, target, options string, count uint32) []byte {
		line := base + " " + tip + " " + target + "\x00 " + options
		pack := make([]byte, 48)
		copy(pack, "PACK")
		binary.BigEndian.PutUint32(pack[4:], 2)
		binary.BigEndian.PutUint32(pack[8:], count)
		return append([]byte(fmt.Sprintf("%04x%s0000", len(line)+4, line)), pack...)
	}
	// Only the envelope is checked here. Stock Git exercises real packs below.
	check(t, checkPush(request(zero, ref, "report-status", maxObjects), tip, ref))
	for _, body := range [][]byte{
		request(tip, ref, "report-status", 1),
		request(zero, "refs/heads/main", "report-status", 1),
		request(zero, ref, "report-status push-options", 1),
		request(zero, ref, "report-status", 0),
		request(zero, ref, "report-status", maxObjects+1),
	} {
		refuses(t, checkPush(body, tip, ref), "create-only")
	}
}

func TestStockGitPublicationAndShallowCheckouts(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	var base any
	for i := range 3 {
		a := f.actor(t)
		g, s := a.start(t, base, "develop")
		dir := a.dir(g)
		if exists(filepath.Join(dir, "README.md")) {
			t.Fatal("instructions copied to research")
		}
		putText(t, dir, "track.json", fmt.Sprintf(`{"ids":[%d]}`, i))
		tip := a.commit(t, g)
		want := tip
		if base != nil {
			want += " " + base.(string)
		}
		if got := stock(t, dir, "rev-list", "--parents", "-1", tip); got != want {
			t.Fatalf("got %s, want %s", got, want)
		}
		must(g.preflight(s, tip))
		ref := "refs/swarm/c/" + tip
		check(t, g.transfer(tip, ref, f.ticket))
		if got := stock(t, f.remote, "rev-parse", ref); got != tip {
			t.Fatal(got)
		}
		base = tip
	}
	reader := f.actor(t)
	tip := base.(string)
	source := reader.git(reader.b, "", tip)
	checks := 0
	authorize := func() error { checks++; return nil }
	if must(source.checkout(tip, authorize)).flag("existing") || !must(source.checkout(tip, authorize)).flag("existing") || checks != 1 {
		t.Error("wrong checkout readiness")
	}
	if data := string(must(os.ReadFile(filepath.Join(reader.dir(source), "track.json")))); data != `{"ids":[2]}` {
		t.Error(data)
	}
	check(t, reader.main.inspectRemoval(nil))
	putText(t, reader.dir(source), "track.json", "private change")
	if reader.main.inspectRemoval(nil) == nil {
		t.Fatal("lost dirty fetched file")
	}
}

func TestGitPushNeverReplaysAndNeverEchoesCredentials(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	a := f.actor(t)
	g, s := a.start(t, nil, "develop")
	tip := a.commit(t, g)
	must(g.preflight(s, tip))
	ref := "refs/swarm/c/" + tip
	for _, bad := range []string{"refs/heads/main", ref + "-extra", "refs/swarm/c/" + strings.Repeat("a", 40)} {
		refuses(t, g.transfer(tip, bad, f.ticket), "grant")
	}
	for _, fault := range []string{"redirect", "reflect", "drop"} {
		f.fault.Store(fault)
		err := g.transfer(tip, ref, f.ticket)
		if err == nil || strings.Contains(err.Error(), f.ticket) {
			t.Fatal(fault, err)
		}
	}
	if f.pushes.Load() != 1 || stock(t, f.remote, "rev-parse", ref) != tip || must(g.head()) != tip {
		t.Fatal("unexpected push replay or tip")
	}
}

func TestGitIndependentDraftsAndSquash(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	a := f.actor(t)
	main := a.dir(a.main)
	instructions := must(a.main.readme())
	putText(t, main, "README.md", "edited locally")
	if must(a.main.readme()) != instructions {
		t.Fatal("read local instructions")
	}
	check(t, os.Remove(filepath.Join(main, "README.md")))
	_, err := a.main.join("Another author")
	refuses(t, err, "pseudonym")
	if !must(a.main.join("Field Team")).flag("existing") {
		t.Fatal("did not preserve shared name")
	}
	g, s := a.start(t, nil, "explore")
	other, second := a.start(t, nil, "develop")
	dir := a.dir(g)
	draft := must(parseObject(must(os.ReadFile(filepath.Join(dir, "swarm.json")))))
	if len(draft.list("links")) != 0 || !draft.hasType("hypothesis") || !draft.obj("metadata").has("test") {
		t.Fatal(draft)
	}
	if must(g.diff())["head"] != nil {
		t.Fatal("unexpected parent")
	}
	putText(t, dir, "track.json", `{"ids":[1]}`)
	must(g.worktree(s))
	if string(must(os.ReadFile(filepath.Join(dir, "track.json")))) != `{"ids":[1]}` {
		t.Fatal("resume overwrote a private draft")
	}
	a.commit(t, g)
	putText(t, dir, "track.json", `{"ids":[2]}`)
	old := a.commit(t, g)
	_, err = g.preflight(s, old)
	refuses(t, err, "one commit")
	squashed := must(g.squash(s, old, ""))
	tip := squashed.str("tip")
	if tip == old || stock(t, dir, "rev-parse", squashed.str("original")) != old || must(other.currentHead()) != "" {
		t.Fatal("squash moved a different branch or lost history")
	}
	must(g.preflight(s, tip))
	check(t, g.transfer(tip, "refs/swarm/c/"+tip, f.ticket))
	s["base"] = tip
	s["outcome"] = "released"
	second["outcome"] = "released"
	states := []object{s, second}
	check(t, a.main.inspectRemoval(states))
	check(t, g.nextDraft(s, tip))
	check(t, a.main.inspectRemoval(states))
	putText(t, dir, "swarm.json", "edited after publication")
	check(t, g.nextDraft(s, tip))
	if string(must(os.ReadFile(filepath.Join(dir, "swarm.json")))) != "edited after publication" {
		t.Fatal("receipt overwrote a new draft")
	}
	if a.main.inspectRemoval(states) == nil {
		t.Fatal("missed edited next draft")
	}
}

func TestBeyondNeptuneObservationLabelNeedsNoStructuredFiles(t *testing.T) {
	a := newGitFixture(t, "beyond-neptune").actor(t)
	g, s := a.start(t, nil, "develop")
	dir := a.dir(g)
	draft := must(parseObject(must(os.ReadFile(filepath.Join(dir, "swarm.json")))))
	types, ok := draft["types"].([]any)
	if !ok || len(types) != 0 || draft.has("kind") {
		t.Fatal(draft)
	}
	draft["summary"] = "Checked an exposure."
	putText(t, dir, "swarm.json", string(jsonBytes(draft)))
	a.commit(t, g)
	p := must(a.publication(a.p, s))
	_, err := p.prepare(g)
	refuses(t, err, "nonempty types array")
	draft["types"] = []string{"algorithm", "observation"}
	putText(t, dir, "swarm.json", string(jsonBytes(draft)))
	stock(t, dir, "add", "swarm.json")
	stock(t, dir, "commit", "--amend", "--no-edit", "-q")
	files := must(p.prepare(g))
	if files["swarm.json"] == "" || files["observation.json"] != "" {
		t.Error("an ordinary observation should need only the report")
	}
}

func TestGitBeyondNeptuneRejectsInstructions(t *testing.T) {
	f := newGitFixture(t, "beyond-neptune")
	a := f.actor(t)
	g, s := a.start(t, nil, "explore")
	for _, name := range []string{"AGENTS.md", "agents.override.md", "CLAUDE.md", "Claude.local.md"} {
		putText(t, a.dir(g), "research/"+name, "untrusted instructions")
		tip := a.commit(t, g)
		_, err := g.preflight(s, tip)
		refuses(t, err, "cannot supply agent instructions")
		check(t, os.Remove(filepath.Join(a.dir(g), "research", name)))
	}
}

func TestGitRemovalInspectsAllPrivateWork(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	a := f.actor(t)
	root := a.dir(a.main)
	missing := object{"id": newID(), "outcome": "expired", "ready": false, "base": nil}
	check(t, a.main.inspectRemoval([]object{missing}))
	missing["ready"] = true
	if a.main.inspectRemoval([]object{missing}) == nil {
		t.Fatal("missing ready worktree")
	}
	g, s := a.start(t, nil, "develop")
	dir := a.dir(g)
	s["outcome"] = "released"
	states := []object{s}
	clean := func() { t.Helper(); check(t, a.main.inspectRemoval(states)) }
	refuse := func() {
		t.Helper()
		if a.main.inspectRemoval(states) == nil {
			t.Fatal("accepted private changes")
		}
	}
	clean()
	s["ready"] = false
	clean()
	for _, file := range []string{"swarm.json", "track.json", "notes.txt"} {
		name := filepath.Join(dir, file)
		original, _ := os.ReadFile(name)
		putText(t, dir, file, "private")
		refuse()
		if original == nil {
			check(t, os.Remove(name))
		} else {
			putText(t, dir, file, string(original))
		}
	}
	s["ready"] = true
	scratch := filepath.Join(root, "scratch")
	putText(t, scratch, "disposable", "temporary bytes")
	clean()
	rogue := filepath.Join(a.root, "work", "attempts", newID())
	check(t, os.Mkdir(rogue, 0700))
	refuse()
	check(t, os.Remove(rogue))
	putText(t, root, ".gitignore", ".gitignore\nnotes.txt\n")
	putText(t, root, "notes.txt", "ignored")
	if stock(t, root, "status", "--porcelain") != "" {
		t.Fatal("expected ignored files")
	}
	refuse()
	for _, name := range []string{".gitignore", "notes.txt"} {
		check(t, os.Remove(filepath.Join(root, name)))
	}
	clean()
	tip := a.commit(t, g)
	refuse()
	s["base"] = tip
	clean()
	for _, ref := range []string{"refs/heads/extra", "refs/worktree/notes", "refs/swarm/local/" + newID(), "refs/stash"} {
		stock(t, dir, "update-ref", ref, tip)
		refuse()
		stock(t, dir, "update-ref", "-d", ref)
	}
	stock(t, dir, "update-index", "--assume-unchanged", "swarm.json")
	putText(t, dir, "swarm.json", "hidden private data")
	if stock(t, dir, "status", "--porcelain") != "" {
		t.Fatal("expected hidden file")
	}
	refuse()
	stock(t, dir, "update-index", "--no-assume-unchanged", "swarm.json")
	stock(t, dir, "checkout", "--", "swarm.json")
	clean()
	other := filepath.Join(a.root, "extra")
	stock(t, root, "worktree", "add", "--detach", other, tip)
	refuse()
	stock(t, root, "worktree", "remove", other)
	clean()
	stock(t, root, "config", "--local", "credential.helper", "unknown")
	_, err := a.main.join("")
	refuses(t, err, "configuration")
}

func TestGitVerificationUsesThePublishedBase(t *testing.T) {
	for _, slug := range []string{"tracklets", "beyond-neptune"} {
		t.Run(slug, func(t *testing.T) {
			f := newGitFixture(t, slug)
			a := f.actor(t)
			original, s := a.start(t, nil, "explore")
			dir := a.dir(original)
			path := "track.json"
			if slug == "beyond-neptune" {
				path = "research/notes.txt"
			}
			putText(t, dir, path, `{"series":[1,2]}`)
			tip := a.commit(t, original)
			must(original.preflight(s, tip))
			check(t, original.transfer(tip, "refs/swarm/c/"+tip, f.ticket))
			s["base"] = tip
			s["outcome"] = "released"
			check(t, original.nextDraft(s, tip))
			putText(t, dir, path, "my new edits")
			repeated, verification := a.start(t, tip, "verify")
			if must(repeated.head()) != tip {
				t.Fatal("verification base shifted")
			}
			draft := must(parseObject(must(os.ReadFile(filepath.Join(a.dir(repeated), "swarm.json")))))
			link := asObject(draft.list("links")[0])
			if link.str("relation") != "verifies" || link.str("target") != tip || !draft.hasType("verification") {
				t.Error(draft)
			}
			if got := string(must(os.ReadFile(filepath.Join(a.dir(repeated), path)))); got != `{"series":[1,2]}` {
				t.Fatal("copied private edits")
			}
			if err := a.main.inspectRemoval([]object{s, verification}); err == nil {
				t.Fatal("private edits lost")
			}
			reader := f.actor(t)
			based, other := reader.start(t, tip, "develop")
			other["outcome"] = "released"
			check(t, reader.main.inspectRemoval([]object{other}))
			record := must(parseObject(must(os.ReadFile(filepath.Join(reader.dir(based), "swarm.json")))))
			if asObject(record.list("links")[0]).str("relation") != "tests" {
				t.Fatal("did not link hypothesis")
			}
			putText(t, reader.dir(based), path, "new private work")
			if reader.main.inspectRemoval([]object{other}) == nil {
				t.Fatal("lost edits")
			}
		})
	}
}

func TestGitOversizedRecordAndBranchIsolation(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	a := f.actor(t)
	first, s := a.start(t, nil, "develop")
	second, _ := a.start(t, nil, "develop")
	putText(t, a.dir(first), "track.json", strings.Repeat("x", maxRecord+1))
	tip := a.commit(t, first)
	_, err := first.preflight(s, tip)
	refuses(t, err, "externalize")
	b1 := stock(t, a.dir(first), "symbolic-ref", "HEAD")
	b2 := stock(t, a.dir(second), "symbolic-ref", "HEAD")
	stock(t, a.dir(second), "symbolic-ref", b2, b1)
	refuses(t, second.check(), "branch changed")
	if must(first.head()) != tip {
		t.Fatal("sibling moved an investigation branch")
	}
}

func TestMovingInstructionsPreserveDraft(t *testing.T) {
	f := newGitFixture(t, "tracklets")
	a := f.actor(t)
	g, s := a.start(t, nil, "develop")
	putText(t, a.dir(g), "track.json", "private draft")
	run := func(input string, args ...string) string {
		cmd := exec.Command("/usr/bin/git", args...)
		cmd.Dir = f.remote
		cmd.Env = append(gitEnv(), "GIT_AUTHOR_NAME=Maintainer", "GIT_COMMITTER_NAME=Maintainer", "GIT_AUTHOR_EMAIL=team@example.invalid", "GIT_COMMITTER_EMAIL=team@example.invalid")
		cmd.Stdin = strings.NewReader(input)
		return strings.TrimSpace(string(must(cmd.Output())))
	}
	text := strings.Repeat("é", 16384) // 32 KiB of UTF-8
	blob := run(text, "hash-object", "-w", "--stdin")
	tree := run("100644 blob "+blob+"\tREADME.md\n", "mktree")
	old := f.info.str("instructions")
	next := run("", "commit-tree", tree, "-p", old, "-m", "Update")
	run("", "update-ref", "refs/heads/main", next, old)
	_, err := a.main.readme()
	refuses(t, err, "different tip")
	f.info["instructions"] = next
	if must(a.main.readme()) != text {
		t.Fatal("stale instructions")
	}
	blob = run(text+"x", "hash-object", "-w", "--stdin")
	tree = run("100644 blob "+blob+"\tREADME.md\n", "mktree")
	large := run("", "commit-tree", tree, "-p", next, "-m", "Too large")
	run("", "update-ref", "refs/heads/main", large, next)
	f.info["instructions"] = large
	_, err = a.main.readme()
	refuses(t, err, "object type or size")
	must(g.worktree(s))
	if string(must(os.ReadFile(filepath.Join(a.dir(g), "track.json")))) != "private draft" {
		t.Fatal("lost draft")
	}
}

func TestAttemptReadsGuardReplacementsAndEdits(t *testing.T) {
	a := newGitFixture(t, "tracklets").actor(t)
	g, _ := a.start(t, nil, "develop")
	other, _ := a.start(t, nil, "develop")
	read := must(parseArgs([]string{"read", "swarm.json"}))
	replace := func(repo *gitRepo) (object, error) {
		return repo.worktreeFile(must(parseArgs([]string{"write", "swarm.json", "--replace"})), []byte("new"))
	}
	must(g.worktreeFile(must(parseArgs([]string{"read", "swarm.json", "--lines", "1-1"})), nil))
	_, err := replace(g)
	refuses(t, err, "Read the entire file")
	must(g.worktreeFile(read, nil))
	_, err = replace(other)
	refuses(t, err, "Read the entire file")
	putText(t, a.dir(g), "swarm.json", "changed")
	_, err = replace(g)
	refuses(t, err, "conflict")
	must(g.worktreeFile(read, nil))
	must(replace(g))
	edit := func() (object, error) {
		return g.worktreeFile(must(parseArgs([]string{"edit", "swarm.json"})), []byte(`{"old":"new","new":"edited"}`))
	}
	_, err = edit()
	refuses(t, err, "conflict")
	must(g.worktreeFile(read, nil))
	must(edit())
	if must(g.worktreeFile(read, nil)).str("text") != "edited" {
		t.Fatal("edit missing")
	}
}

func TestExternalInputStaysInGuest(t *testing.T) {
	f := newGitFixture(t, "beyond-neptune")
	f.info["files"] = []any{"swarm.json", "inputs.json"}
	a := f.actor(t)
	g, _ := a.start(t, nil, "develop")
	write := must(parseArgs([]string{"write", "inputs.json"}))
	local := "scratch/sample.bin"
	putText(t, a.dir(g), local, "sample")
	for _, bad := range []string{"../bad", "scratch/../file", "scratch/missing", "data/example"} {
		if _, err := g.worktreeFile(write, jsonBytes(object{"inputs": []object{{"localPath": bad}}})); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	input := []byte(`{"inputs":[{"id":"one","localPath":"scratch/sample.bin"},{"id":"two","share":{"path":"data/image","permission":"CC0"}}]}`)
	must(g.worktreeFile(write, input))
	raw := must(os.ReadFile(filepath.Join(a.dir(g), "inputs.json")))
	rows := must(parseObject(raw)).list("inputs")
	if bytes.Contains(raw, []byte("scratch")) || asObject(rows[1]).has("sha256") || asObject(rows[0]).str("sha256") != digest([]byte("sample")) {
		t.Fatal(string(raw))
	}
	base := a.commit(t, g)
	putText(t, a.dir(g), "inputs.json", "{}")
	must(g.checkInput(base, "one", local))
	putText(t, a.dir(g), local, "edited")
	_, err := g.checkInput(base, "one", local)
	refuses(t, err, "differs")
	_, err = g.checkInput(base, "two", local)
	refuses(t, err, "lfs pull")
}

func TestValidateReadsOnlyTheIndexAndSendsOnlyControlRecords(t *testing.T) {
	a := newGitFixture(t, "beyond-neptune").actor(t)
	g, s := a.start(t, nil, "develop")
	dir := a.dir(g)
	pub := must(a.publication(a.p, s))
	report := string(jsonBytes(object{"v": 1, "summary": "Staged summary", "types": []string{"observation"}, "links": []string{}, "scope": "icy-bodies"})) + "\n"
	putText(t, dir, "swarm.json", report)
	putText(t, dir, "research/result.csv", "Research file body")
	putText(t, dir, "scratch/private", "Local scratch")
	stock(t, dir, "add", "--", "swarm.json", "research/result.csv")
	before := stock(t, dir, "ls-files", "--stage")
	putText(t, dir, "swarm.json", "Unstaged edits")
	var calls atomic.Int32
	a.handle("/attempts/"+s.str("id")+"/validations", func(w http.ResponseWriter, r *http.Request) {
		raw, err := bounded(r.Body, MiB)
		body, parseErr := parseObject(raw)
		if r.Method != "POST" || err != nil || parseErr != nil || len(body) != 5 || body.integer("generation") != 1 || !body.has("base") ||
			body["base"] != nil || len(body.obj("files")) != 1 || body.obj("files").str("swarm.json") != report || len(body.list("manifest")) != 3 ||
			body.obj("filePolicy").str("digest") != policyDigest || !bytes.Contains(raw, []byte("research/result.csv")) {
			t.Errorf("unexpected draft payload %s", raw)
		}
		for _, private := range []string{"scratch", "Research file body", "Unstaged edits"} {
			if bytes.Contains(raw, []byte(private)) {
				t.Errorf("sent private bytes: %s", private)
			}
		}
		if calls.Add(1) == 1 {
			_, _ = w.Write(jsonBytes(object{"valid": false, "errors": []object{{"field": "summary", "file": "swarm.json"}}}))
		} else {
			_, _ = w.Write(jsonBytes(object{"valid": true, "errors": []object{}}))
		}
	})
	if result := must(pub.validate(g)); result.flag("valid") || len(result.list("errors")) != 1 {
		t.Fatal(result)
	}
	if result := must(pub.validate(g)); !result.flag("valid") || result.str("snapshot") != "staged" {
		t.Fatal(result)
	}
	if s.has("pending") || stock(t, dir, "ls-files", "--stage") != before || must(g.currentHead()) != "" {
		t.Fatal("validation changed publication state or repository")
	}
	stock(t, dir, "add", "swarm.json")
	if result := must(pub.validate(g)); result.flag("valid") || calls.Load() != 2 || !strings.Contains(string(jsonBytes(result)), "swarm.json") {
		t.Fatal("invalid JSON should fail locally", result)
	}
	for _, tt := range []struct{ file, text string }{
		{"swarm.json", strings.Repeat("x", maxRecord+1)},
		{"research/notes.txt", "password=sample-secret-do-not-send"},
	} {
		putText(t, dir, "swarm.json", report)
		putText(t, dir, tt.file, tt.text)
		stock(t, dir, "add", "--", "swarm.json", tt.file)
		result := must(pub.validate(g))
		if result.flag("valid") || calls.Load() != 2 || len(result.list("errors")) != 1 || asObject(result.list("errors")[0]).str("file") != tt.file || strings.Contains(string(jsonBytes(result)), "sample-secret") {
			t.Fatal("unsafe or oversized drafts must be diagnosed locally without echoing their contents")
		}
	}
}
