package main

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"
)

type participant struct {
	invocation
	api                    *client
	p                      *project
	info                   object
	path, attempt, release string
	vm                     *missionVM
}

func (a *participant) inspection() bool { return oneOf(a.command, "read", "ls", "diff") }

func (a *participant) allow(info object) error {
	if a.inspection() || a.command == "mission readme" {
		return nil
	}
	guest := info.obj("guest")
	if !guest.flag("workspace") || a.command == "exec" && !guest.flag("exec") || a.command == "run" && (!guest.flag("run") || info["filePolicy"] == nil) {
		return errors.New("Guest operation unavailable. Check the mission policy and participation status.")
	}
	return nil
}

func (a *participant) refresh() (object, error) {
	current, err := a.api.get(a.path)
	if err != nil {
		return nil, err
	}
	if err := a.p.check(current); err != nil {
		return nil, err
	}
	if err := a.checkUpdates(current); err != nil {
		return nil, err
	}
	return current, a.allow(current)
}

func (a *participant) selectAttempt() (object, error) {
	state, err := a.p.choose(a.attempt)
	if err != nil {
		return nil, err
	}
	a.attempt = state.str("id")
	return state, nil
}

func (a *participant) changes() (object, error) {
	key := []string{"attempt"}
	if a.on("reader") {
		key = []string{"reader", a.flags["reader"]}
	}
	name := []any{key[0], nil}
	if key[0] == "reader" {
		name[1] = key[1]
	} else if a.attempt != "" {
		name[1] = a.attempt
	}
	path := filepath.Join(a.p.journal, "cursor-"+digest(jsonBytes(name)))
	unlock, err := reserve(path+".lock", normalWait)
	if err != nil {
		return nil, err
	}
	defer unlock()
	since := a.flags["since"]
	if since == "" && exists(path) {
		if err := readState(path, &since); err != nil {
			return nil, err
		}
	}
	out, err := a.api.get(a.path + "/changes?since=" + url.QueryEscape(coalesce(since, "0")))
	if err != nil {
		return nil, err
	}
	if !a.on("since") {
		if out.str("cursor") == "" {
			return nil, errors.New("Missing changes cursor")
		}
		err = a.p.withRegistration(func() error { return save(path, out["cursor"]) })
	}
	return out, err
}

func (a *participant) update(s object) (object, error) {
	id := s.str("id")
	file := a.p.path(id)
	unlock, err := reserve(file+".update", normalWait)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := a.p.current(); err != nil {
		return nil, err
	}
	action := a.command
	if action == "heartbeat" {
		action = "renew"
	}
	req := s.pick("generation")
	req.put("reason", a.flags["reason"])
	if action == "progress" {
		req["progress"] = a.arg()
	}
	out, err := a.api.post(a.path+"/attempts/"+id+"/"+action, req)
	if err != nil {
		return nil, err
	}
	if out.str("id") != id {
		return nil, errors.New("Unexpected attempt update")
	}
	if action == "release" {
		return out, save(file, s.merge(out))
	}
	// Keep heartbeats concurrent with guest work and publication. A stale
	// heartbeat must never overwrite a new commit, ticket or final outcome.
	lease := out.pick("expiresAt", "progress")
	if lease["progress"] == nil {
		latest, err := a.p.state(id)
		if err != nil {
			return nil, err
		}
		if latest.has("progress") {
			lease["progress"] = latest["progress"]
		}
	}
	return out, save(file+".lease", lease)
}

func (a *participant) status() (object, error) {
	if id := a.arg(); id != "" {
		if !uuid.MatchString(id) {
			return nil, errors.New("Expected a receipt ID")
		}
		receipt, err := a.api.get(a.path + "/pushes/" + id)
		if err != nil {
			return nil, err
		}
		if receipt.str("id") != id {
			return nil, errors.New("Unexpected receipt identity")
		}
		return receipt, nil
	}
	if _, err := a.selectAttempt(); err != nil {
		return nil, err
	}
	unlock, err := reserve(a.p.path(a.attempt)+".publication", normalWait)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := a.p.current(); err != nil {
		return nil, err
	}
	s, err := a.selectAttempt()
	if err != nil {
		return nil, err
	}
	pub, err := a.publication(a.p, s)
	if err != nil {
		return nil, err
	}
	return pub.reconcile(false)
}

// Only forward discovery options. Agent, mission and attempt selectors
// belong to the authenticated workspace.
func (a *participant) discover() (object, error) {
	query := url.Values{}
	for _, name := range strings.Fields(shapes[a.command].options) {
		if a.on(name) {
			query.Set(name, a.flags[name])
		}
	}
	path := "/" + a.command
	switch a.command {
	case "mission schema":
		path = "/schemas"
		if len(a.args) > 0 {
			path += "/" + url.PathEscape(a.args[0])
		}
		if len(a.args) > 1 {
			query.Set("variant", a.args[1])
		}
	case "search", "gaps":
		path = "/search"
		if a.arg() != "" {
			query.Set("q", a.arg())
		}
		if a.command == "gaps" {
			query.Set("gaps", "true")
		}
	case "compare":
		query["oids[]"] = a.args
	case "graph":
		if a.arg() != "" {
			path += "/" + a.arg()
		}
	case "branch":
		path = "/branches/" + a.arg()
	case "inspect":
		path = "/contributions/" + a.arg()
	case "active":
		path = "/attempts"
	}
	if len(query) != 0 {
		path += "?" + query.Encode()
	}
	return a.api.get(a.path + path)
}

func (a *participant) dispatch() (object, error) {
	f, arg := a.flags, a.arg()
	switch a.command {
	case "decide":
		return a.decide()
	case "mission schema", "active", "search", "gaps", "graph", "branch", "compare", "inspect":
		return a.discover()
	case "changes":
		return a.changes()
	case "status":
		return a.status()
	case "heartbeat", "progress":
		s, err := a.selectAttempt()
		if err != nil {
			return nil, err
		}
		return a.update(s)
	case "handoff":
		if len(utf16.Encode([]rune(arg))) > 2000 {
			return nil, errors.New("Use a short handoff note")
		}
		return object{"handoff": arg}, a.p.withRegistration(func() error {
			if _, err := a.selectAttempt(); err != nil {
				return err
			}
			return save(a.p.path(a.attempt)+".note", arg)
		})
	case "recover":
		return a.recover()
	}
	if !oneOf(a.command, "release", "vm start") {
		if err := a.allow(a.info); err != nil {
			return nil, err
		}
	}
	var input []byte
	var request object
	var err error
	switch a.command {
	case "write":
		input, err = bounded(os.Stdin, 16*MiB)
	case "edit", "patch":
		input, err = bounded(os.Stdin, MiB)
	case "start":
		request, err = a.startRequest()
	}
	if err != nil {
		return nil, err
	}
	var held locks
	defer func() { held.release() }()
	if err := a.reserveWork(&held); err != nil {
		return nil, err
	}
	op, err := a.p.operation()
	if err != nil {
		return nil, err
	}
	if op != nil && !a.inspection() && !oneOf(a.command, "vm start", "mission readme") {
		return nil, unknown("Unresolved " + op.str("command") + " on " + op.str("target") + ". Inspect openswarm status before recover " + op.str("id"))
	}
	switch a.command {
	case "release":
		if _, err := a.selectAttempt(); err != nil {
			return nil, err
		}
		if err := held.acquire(a.p.path(a.attempt)+".publication", normalWait); err != nil {
			return nil, err
		}
		state, err := a.selectAttempt()
		if err != nil {
			return nil, err
		}
		if state["pending"] != nil || state.flag("closing") {
			return nil, errors.New("Reconcile the receipt before releasing the lease.")
		}
		return a.update(state)
	case "vm start":
		g := a.info.obj("guest")
		paused := a.p.record.Joined && g["workspace"] == false && g["exec"] == false && g["run"] == false
		if !paused {
			if err := a.allow(a.info); err != nil {
				return nil, err
			}
		}
		if _, err := a.vm.open("start"); err != nil {
			return nil, err
		}
		out, err := a.vm.status()
		if err == nil && paused {
			out["notice"] = "Mission paused. Only fixed draft inspection is available."
		}
		return out, err
	case "vm remove":
		// reserveWork already holds every agent's work lock for removal.
		a.vm.allWorkLocked = true
		members, err := a.p.members()
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			if err := a.settle(m); err != nil {
				return nil, err
			}
		}
		return a.vm.remove(arg, func(states []object) error {
			git, err := a.openGit("wake", "", "")
			if err != nil {
				return err
			}
			return git.inspectRemoval(states)
		})
	case "join", "mission readme":
		if err := validateRepo(a.info, a.api.origin); err != nil {
			return nil, err
		}
		intent := "wake"
		if a.command == "join" {
			intent = "join"
		}
		git, err := a.openGit(intent, "", "")
		if err != nil {
			return nil, err
		}
		git.info, err = a.refresh()
		if err != nil {
			return nil, err
		}
		if a.command == "mission readme" {
			text, err := git.readme()
			if err != nil {
				return nil, err
			}
			tip := git.info.str("instructions")
			return object{"instructions": tip, "text": text}, nil
		}
		out, err := git.join(f["pseudonym"])
		if err != nil {
			return nil, err
		}
		return out, a.p.completeJoin()
	case "start", "resume":
		return a.checkout(request)
	}
	if a.command == "fetch" || a.on("source") {
		tip := coalesce(f["source"], arg)
		if !oid.MatchString(tip) {
			return nil, errors.New("Expected a full commit ID")
		}
		if _, err := a.api.get(a.path + "/contributions/" + tip); err != nil {
			return nil, err
		}
		git, err := a.openGit("wake", "", tip)
		if err != nil {
			return nil, err
		}
		// Inspection of an existing source remains possible during a pause
		// or recovery. A new checkout is a write and needs the fetch policy.
		// LFS pulls write to disk even on cache hits.
		if a.command == "lfs pull" {
			if _, err := a.refresh(); err != nil {
				return nil, err
			}
		}
		result, err := git.checkout(tip, func() error {
			if a.command == "lfs pull" {
				return nil
			}
			if op != nil || !a.info.obj("guest").flag("workspace") {
				return errors.New("Source missing. Finish recovery or resume the mission before fetching.")
			}
			fetch := *a
			fetch.command = "fetch"
			_, err := fetch.refresh()
			return err
		})
		if err != nil || a.command == "fetch" {
			return result, err
		}
		return a.files(git, nil)
	}
	recovering := a.inspection() && op != nil && op.str("target") == a.attempt && a.attempt != ""
	if !recovering {
		if _, err := a.selectAttempt(); err != nil {
			return nil, err
		}
	}
	publishing := oneOf(a.command, "push", "squash")
	if publishing {
		if err := held.acquire(a.p.path(a.attempt)+".publication", normalWait); err != nil {
			return nil, err
		}
	}
	var state object
	if recovering {
		state, err = a.p.state(a.attempt)
	} else {
		state, err = a.selectAttempt()
	}
	if err != nil {
		return nil, err
	}
	pub, err := a.publication(a.p, state)
	if err != nil {
		return nil, err
	}
	if publishing {
		receipt, err := pub.reconcile(true)
		if err != nil || receipt != nil {
			return receipt, err
		}
	}
	if !state.flag("ready") {
		return nil, errors.New("Use openswarm resume " + a.attempt + " to finish setting up the worktree.")
	}
	if !a.inspection() {
		if err := a.authorize(state, false); err != nil {
			return nil, err
		}
	}
	return a.perform(pub, input)
}

func (a *participant) openGit(intent, attempt, source string) (*gitRepo, error) {
	s, err := a.vm.open(intent)
	if err != nil {
		return nil, err
	}
	return a.git(s, attempt, source), nil
}

func (a *participant) git(s *session, attempt, source string) *gitRepo {
	file := ""
	if attempt != "" {
		file = a.p.path(attempt)
	}
	return &gitRepo{api: a.api, guest: s.guest(attempt, source), info: a.info, common: a.p.dir, file: file}
}

func (a *participant) files(g *gitRepo, input []byte) (object, error) {
	if a.command == "lfs pull" {
		return g.pull(a.args)
	}
	return g.worktreeFile(a.invocation, input)
}

func (a *participant) perform(pub *publication, input []byte) (object, error) {
	g, err := a.openGit("wake", a.attempt, "")
	if err != nil {
		return nil, err
	}
	if err := g.check(); err != nil {
		return nil, err
	}
	if a.inspection() {
		if a.command == "diff" {
			return g.diff()
		}
		return a.files(g, nil)
	}
	if err := a.authorize(pub.state, true); err != nil {
		return nil, err
	}
	storage := &artifacts{pub: pub, git: g}
	switch a.command {
	case "validate":
		return pub.validate(g)
	case "check-input":
		return g.checkInput(pub.state.str("base"), a.arg(), a.args[1])
	case "artifact add":
		return storage.add(a.arg())
	case "artifact get":
		return storage.get(a.arg(), a.flags["output"])
	case "push":
		if a.on("externalize") {
			if _, err := pub.squash(g, storage); err != nil {
				return nil, err
			}
		}
		return pub.push(g)
	}
	return a.record(a.command, func() (object, error) {
		switch a.command {
		case "squash":
			return pub.squash(g, nil)
		case "exec", "run":
			argv := a.args
			if a.command == "run" {
				argv, err = g.guest.recipe(a.info, a.arg(), a.args[1:])
				if err != nil {
					return nil, err
				}
			}
			seconds, _ := positive(coalesce(a.flags["timeout"], "900"), 900)
			return g.guest.execute(argv, seconds)
		default:
			return a.files(g, input)
		}
	})
}

func (a *participant) record(command string, action func() (object, error)) (object, error) {
	file := filepath.Join(a.p.journal, "operation")
	op := object{"id": newID(), "pid": os.Getpid(), "target": a.attempt, "command": command, "startedAt": timestamp()}
	if err := save(file, op); err != nil {
		return nil, err
	}
	out, err := action()
	if !isUnknown(err) {
		if removeErr := os.Remove(file); removeErr != nil {
			return nil, removeErr
		}
	}
	return out, err
}

func (a *participant) recover() (object, error) {
	done, err := lock(filepath.Join(a.p.journal, "work"))
	if err != nil {
		return nil, err
	}
	defer done()
	if err := a.p.current(); err != nil {
		return nil, err
	}
	if a.attempt != "" {
		_, err = a.p.state(a.attempt)
	} else {
		_, err = a.selectAttempt()
	}
	if err != nil {
		return nil, err
	}
	op, err := a.p.operation()
	if err != nil {
		return nil, err
	}
	if !uuid.MatchString(a.arg()) || op.str("id") != a.arg() || op.str("target") != a.attempt {
		return nil, errors.New("Use the exact unresolved operation ID from openswarm status.")
	}
	status, err := a.vm.status()
	if err != nil {
		return nil, err
	}
	if !oneOf(status.str("status"), "stopped", "crashed") {
		return nil, errors.New("Inspect the affected worktree and use openswarm vm stop before acknowledging an unknown operation.")
	}
	return object{"acknowledged": a.arg(), "replayed": false}, os.Remove(filepath.Join(a.p.journal, "operation"))
}
