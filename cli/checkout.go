package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"time"
)

func (p *project) location() string {
	prefix := "openswarm"
	if p.profile != "" {
		prefix += " --agent " + p.profile
	}
	return prefix + " --mission " + p.record.Slug
}

func (a *participant) reserveWork(held *locks) error {
	p := a.p
	if a.command == "start" {
		if err := held.acquire(filepath.Join(p.journal, "swarm-checkout-"+digest([]byte(a.flags["key"]))), 0); err != nil {
			return err
		}
	}
	if a.command != "vm remove" {
		// Agents commonly inspect several files or run Git commands at once.
		// Serialize those calls before inspecting the journal or dispatching.
		// Duplicate starts above and destructive VM removal still fail fast.
		wait := normalWait
		if a.command == "join" {
			wait = 10 * time.Minute
		} else if a.attempt == "" && !a.inspection() && !a.on("source") &&
			!oneOf(a.command, "start", "resume", "fetch", "mission readme", "vm start") {
			// A queued mutation without --attempt could select a new lease.
			wait = 0
		}
		if err := held.acquire(filepath.Join(p.journal, "work"), wait); err != nil {
			return err
		}
		if err := p.current(); err != nil {
			return err
		}
		if a.on("source") || oneOf(a.command, "join", "mission readme", "fetch", "start", "resume") {
			return held.acquire(filepath.Join(p.dir, "repository"), max(wait, time.Minute))
		}
		return nil
	}
	// Freeze membership and all journals through checks and participant approval.
	if err := held.acquire(p.registerLock(), 0); err != nil {
		return err
	}
	if err := p.current(); err != nil {
		return err
	}
	members, err := p.members()
	if err != nil {
		return err
	}
	for _, m := range members {
		if err := held.acquire(filepath.Join(m.journal, "work"), 0); err != nil {
			return err
		}
		op, err := m.operation()
		if err != nil {
			return err
		}
		if op != nil {
			return unknown("Resolve outstanding operations before removing the shared VM. Check " + m.location() + " vm status for operation " + op.str("id") + " on attempt " + op.str("target") + ".")
		}
		states, err := m.attempts()
		if err != nil {
			return err
		}
		for _, s := range states {
			path := m.path(s.str("id"))
			if err := held.acquire(path+".publication", 0); err != nil {
				return err
			}
			if err := held.acquire(path+".update", 0); err != nil {
				return err
			}
		}
	}
	return nil
}

func (a *participant) settle(p *project) error {
	states, err := p.attempts()
	if err != nil {
		return err
	}
	for _, s := range states {
		if err := a.settleAttempt(p, s); err != nil {
			return fmt.Errorf("%w Check %s --attempt %s status.", err, p.location(), s.str("id"))
		}
	}
	return nil
}

func (a *participant) settleAttempt(p *project, s object) error {
	pub, err := a.publication(p, s)
	if err != nil {
		return err
	}
	id := s.str("id")
	base := s.obj("pending").str("tip")
	if base == "" && s.flag("screening") {
		base = s.str("base")
	}
	path := a.path + "/attempts/" + id + "/settlement"
	if base != "" {
		path += "?base=" + base
	}
	result, err := a.api.removalRead(path)
	if err != nil {
		return err
	}
	if result.str("id") != id || result.integer("generation") != s.integer("generation") || !result.flag("settled") {
		return errors.New("Resolve outstanding work or unpublished submissions before removing this VM.")
	}
	if s["pending"] != nil {
		if err := pub.recoverPublished(); err != nil {
			return err
		}
	}
	if s.flag("closing") || oneOf(s.str("outcome"), "active", "screening") {
		s["closing"] = false
		s["outcome"] = "lease_lost"
		return save(p.path(id), s)
	}
	return nil
}

func (a *participant) live(id string) (object, error) {
	return a.api.post(a.path+"/attempts/"+id+"/resume", object{})
}

func validAttempt(s object) bool {
	return uuid.MatchString(s.str("id")) && s.integer("generation") >= 0 && s.has("base") && (s["base"] == nil || oid.MatchString(s.str("base")))
}

func match(s, live object) error {
	if !validAttempt(live) || live.str("id") != s.str("id") || live.integer("generation") != s.integer("generation") || live.str("outcome") != "active" || live["base"] != s["base"] && !s.flag("screening") {
		return errors.New("Attempt lease changed. Check openswarm status.")
	}
	return nil
}

func (a *participant) authorize(s object, refresh bool) error {
	if s.str("outcome") != "active" || s.flag("closing") || s["pending"] != nil && a.command != "push" {
		return errors.New("Attempt closed or publication pending. Check openswarm status.")
	}
	if refresh {
		if _, err := a.refresh(); err != nil {
			return err
		}
	}
	live, err := a.live(s.str("id"))
	if err != nil {
		return err
	}
	return match(s, live)
}

func (a *participant) checkout(request object) (object, error) {
	p := a.p
	resume := request == nil
	var active object
	var err error
	checkStatus := errors.New("Check openswarm status before resuming.")
	if resume {
		id := a.arg()
		var known object
		if exists(p.path(id)) {
			known, err = p.choose(id)
			if err != nil {
				return nil, err
			}
			if known["pending"] != nil || known.flag("closing") {
				return nil, checkStatus
			}
		}
		active, err = a.live(id)
		if err != nil {
			return nil, err
		}
		if known != nil {
			if err := match(known, active); err != nil {
				return nil, err
			}
		}
	}
	// A failed VM wake must not cost a new investigation slot.
	boot, err := a.vm.open("wake")
	if err != nil {
		return nil, err
	}
	if _, err := a.refresh(); err != nil {
		return nil, err
	}
	if !resume {
		active, err = a.api.post(a.path+"/attempts", request)
		if err != nil {
			return nil, err
		}
	}
	if active.str("outcome") != "active" {
		return nil, errors.New("Attempt already closed. Use a fresh decision key.")
	}
	if !validAttempt(active) || resume && active.str("id") != a.arg() {
		return nil, errors.New("Invalid attempt response")
	}
	id := active.str("id")
	a.attempt = id
	file := p.path(id)
	unlock, err := reserve(file+".publication", normalWait)
	if err != nil {
		return nil, err
	}
	defer unlock()
	state := object{}.merge(active).merge(object{"agent": p.agent, "workspace": p.record.ID, "ready": false})
	if exists(file) {
		state, err = p.choose(id)
		if err != nil {
			return nil, err
		}
		if state["pending"] != nil || state.flag("closing") || state.str("outcome") != "active" {
			return nil, checkStatus
		}
		if err := match(state, active); err != nil {
			return nil, err
		}
	} else if err := save(file, state); err != nil {
		return nil, err
	}
	g := a.git(boot, id, "")
	if state.flag("ready") {
		if err := g.check(); err != nil {
			return nil, err
		}
	}
	if resume {
		latest, err := a.live(id)
		if err != nil {
			return nil, err
		}
		if err := match(state, latest); err != nil {
			return nil, err
		}
	}
	active["base"] = state["base"]
	out, err := g.worktree(active)
	if err != nil {
		return nil, err
	}
	if !state.flag("ready") {
		state["ready"] = true
		err = save(file, state)
	}
	return out, err
}
