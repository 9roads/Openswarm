package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A pending request pins its exact base, tip, idempotency key and completion
// intent. Credentials are only ever used from the live response.
type publication struct {
	*participant
	workspace *project
	file      string
	state     object
}

func (a *participant) publication(p *project, s object) (*publication, error) {
	req := s.obj("pending")
	if s["pending"] != nil && (!req.has("base") || req["base"] != s["base"] || req.integer("generation") != s.integer("generation") || req.str("attempt") != s.str("id") || !oid.MatchString(req.str("tip")) || req.has("id") && !uuid.MatchString(req.str("id")) || req.has("transfer") && !uuid.MatchString(req.str("transfer"))) {
		return nil, errors.New("Pending publication does not match this investigation.")
	}
	return &publication{a, p, p.path(s.str("id")), s}, nil
}

func (p *publication) save() error { return save(p.file, p.state) }

func (p *publication) retire(reason string) error {
	if err := save(p.file+".refused-"+newID(), object{"pending": p.state["pending"], "reason": reason}); err != nil {
		return err
	}
	delete(p.state, "pending")
	return nil
}

func (p *publication) refused(err error) error {
	req := p.state.obj("pending")
	e, ok := err.(*failure)
	if req == nil || req.has("id") || !ok {
		return err
	}
	limit := req.has("reservation") && !req.has("transfer") && !req.flag("requesting") && (e.status == 413 && oneOf(e.code, "slice_limit", "record_limit") || e.status == 429 && e.code == "artifact_quota")
	invalid := (e.status == 400 || e.status == 404 || e.status == 422) && !oneOf(e.code, "key_reused", "manifest_mismatch", "request_failed", "unknown_mission")
	if limit || invalid || e.status == 409 && e.code == "lease_lost" {
		if saveErr := p.retire(e.code); saveErr != nil {
			return saveErr
		}
		if saveErr := p.save(); saveErr != nil {
			return saveErr
		}
	}
	return err
}

func (p *publication) public(history object) (object, error) {
	out := object{}.merge(p.state)
	delete(out, "screenedParents")
	if req := out.obj("pending"); req != nil {
		out["pending"] = req.pick("id", "tip", "complete", "transfer")
	} else if out.str("outcome") == "active" && out.obj("last").str("retry") == "correct_draft" {
		out["next"] = refusalGuidance(out.obj("last").str("error"))
	}
	op, err := p.workspace.operation()
	if err != nil {
		return nil, err
	}
	if op != nil {
		out["operation"] = op
	}
	if exists(p.file + ".note") {
		var note string
		if err := readState(p.file+".note", &note); err != nil {
			return nil, err
		}
		out["handoff"] = note
	}
	if history != nil {
		out["submissions"] = history["submissions"]
	}
	return out, nil
}

func (p *publication) mutate(label string, action func() error) error {
	if err := p.authorize(p.state, true); err != nil {
		return err
	}
	_, err := p.record(coalesce(label, p.command), func() (object, error) { return nil, action() })
	return err
}

func (p *publication) accept(receipt object, g *gitRepo) (object, error) {
	s := p.state
	req := s.obj("pending")
	screening := p.info.flag("screening")
	expected := req.str("id")
	if screening {
		expected = req.str("transfer")
	}
	tip := req.str("tip")
	if expected == "" || receipt.str("id") != expected || receipt.str("oid") != tip {
		return nil, errors.New("Publication identity changed. Preserve the journal and check the receipt.")
	}
	// Never retain an authorization, even when a server sends one with a receipt.
	delete(receipt, "ticket")
	if screening {
		s["screening"] = true
	}
	status := receipt.str("state")
	if code := req.str("refusal"); !screening && code != "" && status == "requested" && receipt.str("retry") == "push_same_tip" {
		if err := p.retire(code); err != nil {
			return nil, err
		}
		receipt["retry"] = "correct_draft"
		receipt["error"] = code
		s["last"] = receipt
		if err := p.save(); err != nil {
			return nil, err
		}
		return object{"next": refusalGuidance(code)}.merge(receipt), nil
	}
	if status != "published" && !(screening && oneOf(status, "pending", "waiting", "approved")) {
		if oneOf(status, "rejected", "expired", "blocked") {
			s["last"] = receipt
			delete(s, "pending")
		}
		return receipt, p.save()
	}
	ended := oneOf(receipt.str("completion"), "completed", "lease_lost", "restricted")
	s["base"] = tip
	if hypothesis := req.str("hypothesis"); hypothesis != "" {
		if screening && status != "published" {
			if s.obj("screenedParents") == nil {
				s["screenedParents"] = object{}
			}
			s.obj("screenedParents")[tip] = s.pick("branch", "hypothesis")
		}
		s["branch"] = tip
		s["hypothesis"] = hypothesis
	}
	delete(s, "pending")
	s["last"] = receipt
	s["closing"] = screening && req.flag("complete") && !ended
	if ended {
		s["outcome"] = receipt["completion"]
	}
	if err := p.save(); err != nil {
		return nil, err
	}
	// Reconciliation is host-only. A later status must never reset a dirty file.
	if g != nil && !req.flag("complete") && !ended {
		err := p.mutate("next draft", func() error { return g.nextDraft(s, tip) })
		if isUnknown(err) {
			op, _ := p.workspace.operation()
			e := unknown("Submission " + expected + " recorded. Do not repeat the push. Inspect swarm.json and check openswarm status before recovering operation " + op.str("id"))
			var original *failure
			if errors.As(err, &original) {
				e.exit = original.exit
			}
			return nil, e
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "Submission recorded. Inspect swarm.json before preparing the next change.")
		}
	}
	return receipt, nil
}

func (p *publication) recoverPublished() error {
	id := p.state.obj("pending").str("id")
	unresolved := errors.New("Resolve outstanding receipts before removing this VM.")
	if id == "" || p.info.flag("screening") || p.state.flag("screening") || p.state.str("agent") == p.workspace.agent {
		return unresolved
	}
	receipt, err := p.api.removalRead(p.path + "/pushes/" + id + "?attempt=" + p.state.str("id"))
	if err != nil {
		return err
	}
	if receipt.str("state") != "published" || !receipt.flag("visible") {
		return unresolved
	}
	_, err = p.accept(receipt, nil)
	return err
}

func (p *publication) confirm(g *gitRepo) (object, error) {
	id := p.state.obj("pending").str("id")
	receipt, err := p.api.post(p.path+"/pushes/"+id+"/confirm", object{})
	if e, ok := err.(*failure); ok && e.status == 409 && e.receipt != nil {
		receipt = e.receipt
	} else if err != nil {
		return nil, err
	}
	return p.accept(receipt, g)
}

func (p *publication) screened(id string) (object, error) {
	receipt, err := p.api.get(p.path + "/pushes/" + id)
	if e, ok := err.(*failure); ok && e.status == 404 && e.code == "unknown_push" {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return p.accept(receipt, nil)
}

func (p *publication) settled() (bool, error) {
	s := p.state
	result, err := p.api.get(p.path + "/attempts/" + s.str("id") + "/settlement")
	if err != nil {
		return false, err
	}
	settled, ok := result["settled"].(bool)
	if !ok || result.str("id") != s.str("id") || result.integer("generation") != s.integer("generation") {
		return false, errors.New("Unexpected attempt settlement. Preserve the journal and check the receipt.")
	}
	return settled, nil
}

func (p *publication) closed(forPush bool) (object, error) {
	if oneOf(p.state.str("outcome"), "active", "screening") {
		p.state["outcome"] = "lease_lost"
	}
	if err := p.retire(p.state.str("outcome")); err != nil {
		return nil, err
	}
	if err := p.save(); err != nil {
		return nil, err
	}
	if forPush {
		return nil, errors.New("Attempt closed before publication. The draft is preserved.")
	}
	return p.public(nil)
}

func (p *publication) requestGrant(snapshot *snapshot) (object, error) {
	req := p.state.obj("pending")
	req["requesting"] = true
	if err := p.save(); err != nil {
		return nil, err
	}
	body := req.pick("generation", "attempt", "base", "tip", "key", "complete")
	if snapshot != nil {
		body["snapshot"] = snapshot
	}
	grant, err := p.api.post(p.path+"/pushes", body)
	if err != nil {
		if e, ok := err.(*failure); ok && snapshot != nil && e.status == 409 && e.code == "reserved" {
			if err := p.retire(e.code); err != nil {
				return nil, err
			}
			if err := p.save(); err != nil {
				return nil, err
			}
		}
		return nil, err
	}
	if snapshot != nil {
		return grant, nil
	}
	if !uuid.MatchString(grant.str("id")) || grant.str("oid") != req.str("tip") || req.has("id") && grant["id"] != req["id"] {
		return nil, errors.New("Ticket identity changed. Check the original receipt.")
	}
	req["id"] = grant["id"]
	return grant, p.save()
}

func (p *publication) history() (object, error) {
	s := p.state
	data, err := p.api.get(p.path + "/pushes?attempt=" + s.str("id"))
	if err != nil {
		return nil, err
	}
	if data.list("submissions") == nil {
		return nil, errors.New("Missing submission history")
	}
	if outcome := data.str("outcome"); outcome != "" {
		s["outcome"] = outcome
		if s.flag("closing") && outcome != "screening" {
			s["closing"] = false
		}
	}
	rows := data.list("submissions")
	latest := map[string]object{}
	last := s.obj("last")
	for i := len(rows) - 1; i >= 0; i-- {
		row := asObject(rows[i])
		if latest[row.str("oid")] == nil {
			latest[row.str("oid")] = row
		}
		if last != nil && row["id"] == last["id"] && row["oid"] == last["oid"] {
			if row["state"] != last["state"] {
				s["last"] = row
			}
			last = nil
		}
	}
	invalidated := false
	for i := len(rows) - 1; i >= 0; i-- {
		row := asObject(rows[i])
		if s["base"] != row["oid"] {
			continue
		}
		if !oneOf(row.str("state"), "rejected", "expired", "blocked") {
			break
		}
		if !row.has("base") || row["base"] != nil && !oid.MatchString(row.str("base")) {
			return nil, errors.New("Unexpected screening receipt base")
		}
		if req := s.obj("pending"); req != nil {
			for _, v := range rows {
				item := asObject(v)
				if item["id"] == req["transfer"] || item["oid"] == req["tip"] {
					return nil, errors.New("Screening changed. Check openswarm status again before retrying.")
				}
			}
			if err := p.retire("parent_" + row.str("state")); err != nil {
				return nil, err
			}
		}
		invalidated = true
		s["base"] = row["base"]
		s["closing"] = false
		if s["branch"] == row["oid"] {
			parent := s.obj("screenedParents").obj(row.str("oid"))
			s["branch"] = parent["branch"]
			s["hypothesis"] = parent["hypothesis"]
		}
	}
	parents := s.obj("screenedParents")
	for id := range parents {
		current := latest[id]
		if current == nil || oneOf(current.str("state"), "published", "rejected", "expired", "blocked") {
			delete(parents, id)
		}
	}
	if len(parents) == 0 {
		delete(s, "screenedParents")
	}
	return object{"submissions": rows, "invalidated": invalidated, "held": latest[s.str("base")].str("state") == "held"}, p.save()
}

func (p *publication) lease() error {
	s := p.state
	if s.str("outcome") != "active" || !p.info.obj("guest").flag("workspace") {
		return nil
	}
	live, err := p.live(s.str("id"))
	if e, ok := err.(*failure); ok && e.status == 409 && e.code == "lease_lost" {
		s["outcome"] = "lease_lost"
		return p.save()
	}
	if err != nil {
		return err
	}
	if live.str("id") != s.str("id") || live.integer("generation") != s.integer("generation") || live.str("outcome") != "active" {
		return errors.New("Attempt identity changed. Preserve the local draft.")
	}
	return nil
}

// Resolve lost HTTP replies by replaying only the recorded request. A status
// check may confirm an upload, but never opens the guest or sends a pack.
func (p *publication) reconcile(forPush bool) (object, error) {
	s := p.state
	req := s.obj("pending")
	screen := p.info.flag("screening")
	if screen && req.has("transfer") {
		o, err := p.screened(req.str("transfer"))
		if err != nil || o != nil {
			return o, err
		}
	}
	var history object
	var err error
	if s.flag("screening") {
		history, err = p.history()
		if err != nil {
			return nil, err
		}
		if history.flag("invalidated") {
			if forPush {
				return nil, errors.New("Screening invalidated the parent. Inspect the draft before correcting it.")
			}
			return p.public(history)
		}
	}
	if screen && req.has("transfer") && req.flag("requesting") && !req.has("id") {
		settled, err := p.settled()
		if err != nil {
			return nil, err
		}
		if settled {
			o, err := p.screened(req.str("transfer"))
			if err != nil || o != nil {
				return o, err
			}
			return p.closed(forPush)
		}
	}
	if req.has("reservation") && !req.has("transfer") {
		if _, err := p.recoverTransfer(); err != nil {
			return nil, p.refused(err)
		}
	}
	if !screen && req != nil {
		if req.flag("requesting") && !req.has("id") {
			if _, err := p.requestGrant(nil); err != nil {
				return nil, p.refused(err)
			}
		}
		if req.has("id") {
			receipt, err := p.confirm(nil)
			if err != nil || receipt.str("retry") != "push_same_tip" {
				return receipt, err
			}
			if receipt.str("state") == "requested" {
				settled, err := p.settled()
				if err != nil {
					return nil, err
				}
				if settled {
					latest, err := p.confirm(nil)
					if err != nil || latest.str("state") != "requested" || latest.str("retry") != "push_same_tip" {
						return latest, err
					}
					return p.closed(forPush)
				}
			}
			if !forPush {
				return receipt, nil
			}
		}
	}
	if forPush {
		if history.flag("held") {
			return nil, errors.New("Submission held for review. Check openswarm status.")
		}
		if s.flag("closing") {
			return nil, errors.New("Already submitted for completion. Check openswarm status.")
		}
		return nil, nil
	}
	if !req.flag("requesting") && !req.has("id") {
		if history == nil {
			if err := p.lease(); err != nil {
				return nil, err
			}
		}
		if req != nil && oneOf(s.str("outcome"), "expired", "released", "lease_lost") {
			if err := p.retire(s.str("outcome")); err != nil {
				return nil, err
			}
			if err := p.save(); err != nil {
				return nil, err
			}
			return p.public(history)
		}
	}
	out, err := p.public(history)
	if err != nil {
		return nil, err
	}
	if id := req.str("transfer"); id != "" {
		transfer, err := p.api.get(p.path + "/transfers/" + id)
		if err != nil {
			return nil, err
		}
		if transfer.str("id") != id {
			return nil, errors.New("Unexpected transfer identity")
		}
		out["transfer"] = transfer
	}
	return out, nil
}

func (p *publication) squash(g *gitRepo, storage *artifacts) (object, error) {
	s := p.state
	tip, err := g.head()
	if err != nil {
		return nil, err
	}
	if tip == s.str("base") || s.obj("pending") != nil || s.str("outcome") != "active" || s.flag("closing") {
		return nil, errors.New("No eligible unpublished experiment")
	}
	revision := tip
	if s["base"] != nil {
		revision = s.str("base") + ".." + tip
	}
	history, err := g.run("rev-list", "--max-count=33", revision)
	if err != nil {
		return nil, err
	}
	commits := strings.Split(strings.TrimSpace(history), "\n")
	if len(commits) > 32 {
		return nil, errors.New("Limit experiments to 32 commits")
	}
	for _, id := range commits {
		if !oid.MatchString(id) {
			return nil, errors.New("Invalid local commit history")
		}
		if _, err := p.api.get(p.path + "/unpublished/" + id); err != nil {
			return nil, err
		}
	}
	if storage != nil {
		return nil, storage.externalize(s, tip)
	}
	return g.squash(s, tip, "")
}

func (p *publication) prepare(g *gitRepo) (map[string]string, error) {
	tip, err := g.head()
	if err != nil {
		return nil, err
	}
	s := p.state
	req := s.obj("pending")
	key := p.flags["key"]
	complete := p.on("complete")
	if req != nil {
		if key != "" && key != req.str("key") || complete && !req.flag("complete") {
			return nil, errors.New("Use the original publication key and completion intent")
		}
		if tip != req.str("tip") {
			return nil, errors.New("Restore the pending tip before retrying openswarm push")
		}
	}
	files, err := g.preflight(s, tip)
	if err != nil || req != nil {
		return files, err
	}
	record, err := parseObject([]byte(files["swarm.json"]))
	if err != nil {
		return nil, err
	}
	if len(record.list("types")) == 0 {
		return nil, errors.New("Set a nonempty types array in swarm.json before publishing. See openswarm mission readme for examples and required evidence.")
	}
	if g.info.str("slug") == "beyond-neptune" && !record.hasType("verification") {
		structured := files["discovery.json"] != "" || record.obj("metadata").has("finding")
		if files["observation.json"] != "" && files["inputs.json"] == "" || structured && record.hasType("observation") && files["observation.json"] == "" {
			return nil, errors.New("Include inputs.json and observation.json for structured visits. See openswarm mission schema observation.")
		}
		if files["observation.json"] != "" && !record.hasType("observation") {
			return nil, errors.New("Add observation to types in swarm.json when publishing observation.json.")
		}
	}
	if record.has("metadata") && !validMetadata(record["metadata"]) {
		return nil, errors.New("Unsafe or oversized metadata")
	}
	links := record.list("links")
	if links == nil || len(links) > 16 {
		return nil, errors.New("Invalid links")
	}
	var sources []string
	if s["base"] != nil {
		sources = append(sources, s.str("base"))
	}
	for _, item := range links {
		id := asObject(item).str("target")
		if !oid.MatchString(id) {
			return nil, errors.New("Invalid links")
		}
		if !oneOf(id, sources...) {
			sources = append(sources, id)
		}
	}
	if len(sources) > 0 {
		data, err := p.api.get(p.path + "/reviews?sources[]=" + strings.Join(sources, "&sources[]="))
		if err != nil {
			return nil, err
		}
		if data.list("items") == nil {
			return nil, errors.New("Invalid source reviews")
		}
		for _, item := range data.list("items") {
			source := asObject(item)
			warning := "Cited source under review"
			if source["oid"] == s["base"] {
				warning = "Base under review"
			}
			fmt.Fprintln(os.Stderr, terminalText(string(jsonBytes(object{"warning": warning}.merge(source.pick("oid", "notices"))))))
		}
	}
	req = object{"attempt": s["id"], "generation": s["generation"], "base": s["base"], "key": coalesce(key, newID()), "tip": tip, "complete": complete}
	if record.hasType("hypothesis") {
		req.put("hypothesis", record.str("summary"))
	}
	s["pending"] = req
	return files, nil
}

func (p *publication) push(g *gitRepo) (object, error) {
	if p.state.str("outcome") != "active" || p.state.flag("closing") {
		return nil, errors.New("Attempt closed")
	}
	files, err := p.prepare(g)
	if err != nil {
		return nil, err
	}
	req := p.state.obj("pending")
	if p.info["filePolicy"] != nil && !req.has("id") {
		if err := p.prepareTransfer(g, files); err != nil {
			return nil, p.refused(err)
		}
	}
	release, err := reserve(filepath.Join(p.workspace.dir, "publish"), 2*time.Minute)
	if err != nil {
		return nil, err
	}
	defer release()
	if err := p.authorize(p.state, true); err != nil {
		return nil, p.refused(err)
	}
	tip := req.str("tip")
	if p.info.flag("screening") {
		snap, err := g.snapshot(tip)
		if err != nil {
			return nil, err
		}
		receipt, err := p.requestGrant(&snap)
		if err != nil {
			return nil, p.refused(err)
		}
		return p.accept(receipt, g)
	}
	grant, err := p.requestGrant(nil)
	if err != nil {
		return nil, p.refused(err)
	}
	if grant.str("ticket") == "" || grant.str("ref") == "" || !oneOf(grant.str("state"), "requested", "admitted") {
		return p.confirm(g)
	}
	err = g.check()
	if err == nil {
		err = g.transfer(tip, grant.str("ref"), grant.str("ticket"))
	}
	if err == nil {
		return p.confirm(g)
	}
	if refusal, ok := err.(admissionRefused); ok {
		req["refusal"] = refusal.reason
		if err := p.save(); err != nil {
			return nil, err
		}
	}
	receipt, confirmErr := p.confirm(nil)
	if confirmErr != nil {
		return nil, confirmErr
	}
	if receipt.str("state") == "published" {
		return receipt, nil
	}
	if code := receipt.str("error"); receipt.str("retry") == "correct_draft" && code != "" {
		e := problem(code, "Git refused this submission ("+code+").")
		e.draft = true
		return nil, e
	}
	return nil, fmt.Errorf("%s. Check openswarm status %s before retrying.", err, grant.str("id"))
}
