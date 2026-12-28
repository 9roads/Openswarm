package main

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type gitRepo struct {
	api          *client
	guest        *guest
	info         object
	common, file string
}

func (g *gitRepo) git(args []string, opt guestOptions) ([]byte, error) {
	fixed := []string{"/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "credential.helper=", "-c", "protocol.allow=never", "-c", "submodule.recurse=false"}
	return g.guest.run(append(fixed, args...), opt)
}

func (g *gitRepo) runWith(opt guestOptions, args ...string) (string, error) {
	b, err := g.git(args, opt)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(b) {
		return "", errors.New("Invalid Git response encoding")
	}
	return string(b), nil
}

func (g *gitRepo) run(args ...string) (string, error) { return g.runWith(guestOptions{}, args...) }

func (g *gitRepo) currentHead() (string, error) {
	raw, err := g.run("rev-parse", "--revs-only", "HEAD")
	if err != nil {
		return "", err
	}
	tip := strings.TrimSpace(raw)
	if raw != "" && !oid.MatchString(tip) {
		return "", errors.New("Invalid local tip")
	}
	return tip, nil
}

func (g *gitRepo) head() (string, error) {
	tip, err := g.currentHead()
	if err == nil && tip == "" {
		err = errors.New("Create a research commit first.")
	}
	return tip, err
}

func (g *gitRepo) diff() (object, error) {
	tip, err := g.currentHead()
	if err != nil {
		return nil, err
	}
	status, err := g.run("status", "--short")
	if err != nil {
		return nil, err
	}
	diff, err := g.run("diff", "--no-ext-diff", "--no-textconv", coalesce(tip, gitID("tree", nil)), "--")
	result := object{"head": nil, "status": status, "text": status + diff}
	result.put("head", tip)
	return result, err
}

func (g *gitRepo) workspace(action string, fields object) (bool, error) {
	if fields == nil {
		fields = object{}
	}
	opt := guestOptions{cwd: "/work", input: jsonBytes(fields), max: 64}
	if action == "inspect" {
		opt.timeout = g.guest.budget()
	}
	reply, err := g.guest.run(helperCommand("git_workspace", action, repo, g.guest.root, g.guest.home), opt)
	if err != nil {
		return false, err
	}
	status := strings.TrimSpace(string(reply))
	if !oneOf(status, "ready", "pending") {
		return false, errors.New("Invalid Git workspace state")
	}
	return status == "ready", nil
}

func (g *gitRepo) check() error {
	ready, err := g.workspace("check", nil)
	if err != nil {
		return err
	}
	if !ready {
		return errors.New("Incomplete guest workspace")
	}
	return nil
}

func (g *gitRepo) refs() (object, error) {
	file := filepath.Join(g.common, "managed-refs")
	if exists(file) {
		return readRecord(file)
	}
	return object{}, nil
}

func (g *gitRepo) remember(ref, tip string) error {
	unlock, err := reserve(filepath.Join(g.common, "managed-refs.lock"), normalWait)
	if err != nil {
		return err
	}
	defer unlock()
	refs, err := g.refs()
	if err != nil {
		return err
	}
	if refs.str(ref) == tip {
		return nil
	}
	refs[ref] = tip
	return save(filepath.Join(g.common, "managed-refs"), refs)
}

func (g *gitRepo) fetch(tip string) error {
	if !oid.MatchString(tip) {
		return errors.New("Invalid fetch target")
	}
	if err := g.remember("refs/swarm/fetch/"+tip, tip); err != nil {
		return err
	}
	ref := "refs/swarm/c/" + tip
	if tip == g.info.str("instructions") {
		ref = "refs/heads/main"
	}
	return g.transfer(tip, ref, "")
}

func (g *gitRepo) rememberDraft(id string, base any, files map[string]string, tracked bool) error {
	if !uuid.MatchString(id) {
		return errors.New("Invalid attempt")
	}
	hashes := object{}
	for k, v := range files {
		if !tracked || k == "swarm.json" {
			hashes[k] = digest([]byte(v))
		}
	}
	return save(filepath.Join(g.common, "draft-"+id), object{"base": base, "tracked": tracked, "hashes": hashes})
}

func (g *gitRepo) inspectRemoval(states []object) error {
	if g.guest.root != repo {
		return errors.New("Inspect the mission repository first")
	}
	attempts := object{}
	for _, a := range states {
		id := a.str("id")
		closed := oneOf(a.str("outcome"), "released", "expired", "lease_lost")
		row := object{"base": a["base"], "incomplete": closed && a["ready"] == false}
		file := filepath.Join(g.common, "draft-"+id)
		if closed && exists(file) {
			draft, err := readRecord(file)
			if err != nil {
				return err
			}
			if draft.has("base") && draft["base"] == a["base"] {
				row["draft"] = draft
			}
		}
		attempts[id] = row
	}
	refs, err := g.refs()
	if err != nil {
		return err
	}
	ready, err := g.workspace("inspect", object{"attempts": attempts, "refs": refs})
	if err != nil {
		return err
	}
	if !ready {
		return errors.New("Cannot verify all worktrees. Preserve the mission disk.")
	}
	return nil
}

func (g *gitRepo) join(pseudonym string) (object, error) {
	if g.guest.root != repo {
		return nil, errors.New("Join from the mission repository")
	}
	existing, err := g.workspace("init", object{"username": coalesce(pseudonym, "Swarm researcher")})
	if err != nil {
		return nil, err
	}
	if existing && pseudonym != "" {
		author, err := g.runWith(guestOptions{max: 512}, "config", "--local", "--get", "user.name")
		if err != nil {
			return nil, err
		}
		if author != pseudonym+"\n" {
			return nil, errors.New("This shared VM uses a different public pseudonym. Confirm the shared name before joining without --pseudonym.")
		}
	}
	if _, err := g.readme(); err != nil {
		return nil, err
	}
	screening := "disabled"
	if g.info.flag("screening") {
		screening = "required"
		if g.info.flag("screeningExempt") {
			screening = "exempt"
		}
	}
	return g.info.pick("instructions", "screeningExemptUntil").merge(object{"path": repo, "mission": g.info["slug"], "editorScreening": screening, "existing": existing, "notice": "Git author metadata is public. All agents on this disk share one pseudonym."}), nil
}

const maxInstructions = 32 * 1024

func (g *gitRepo) readme() (string, error) {
	if err := g.check(); err != nil {
		return "", err
	}
	tip := g.info.str("instructions")
	if err := g.fetch(tip); err != nil {
		return "", err
	}
	_, root, err := g.commit(tip)
	if err != nil {
		return "", err
	}
	entries, err := g.entries(root, false)
	if err != nil {
		return "", err
	}
	if len(entries) != 1 || entries[0].path != "README.md" {
		return "", errors.New("Expected only README.md on main")
	}
	blobs, err := g.objects("blob", ids(entries), maxInstructions)
	if err != nil {
		return "", err
	}
	text := string(blobs[0])
	if strings.TrimSpace(text) == "" || !utf8.ValidString(text) || containsSecret(text) {
		return "", errors.New("Invalid mission instructions")
	}
	return text, nil
}

func (g *gitRepo) worktree(a object) (object, error) {
	if a.str("outcome") != "active" {
		return nil, errors.New("Attempt already closed")
	}
	id := a.str("id")
	if !uuid.MatchString(id) || g.guest.root != "/work/attempts/"+id {
		return nil, errors.New("Attempt path mismatch")
	}
	result := object{"path": g.guest.root}.merge(a)
	ready, err := g.workspace("probe", nil)
	if err != nil || ready {
		return result, err
	}
	base := a.str("base")
	research := g.info["filePolicy"] != nil
	source := map[string]string{}
	if base != "" {
		if err := g.fetch(base); err != nil {
			return nil, err
		}
		snapshot, err := g.snapshot(base)
		if err != nil {
			return nil, err
		}
		source = snapshot.Files
	} else if a.str("activity") == "verify" {
		return nil, errors.New("Verification needs a published contribution.")
	}
	files := map[string]string{}
	if research {
		if base == "" {
			files[".gitattributes"] = attributes
		} else {
			for k, v := range source {
				files[k] = v
			}
		}
	}
	allowed, err := stringList(g.info["files"])
	if err != nil {
		return nil, err
	}
	for name, v := range g.info.obj("draft") {
		if !recordPath.MatchString(name) || !oneOf(name, allowed...) {
			return nil, errors.New("Invalid mission draft path")
		}
		b, err := json.MarshalIndent(v, "", "  ")
		if err != nil {
			return nil, err
		}
		files[name] = coalesce(source[name], string(b)+"\n")
	}
	draft := g.reportDraft(a["scope"])
	link := func(relation, why string) {
		draft["links"] = []object{{"target": base, "relation": relation, "why": why}}
	}
	switch a.str("activity") {
	case "verify":
		draft["types"] = []string{"verification"}
		link("verifies", "Recheck the exact published input.")
	case "explore":
		draft["types"] = []string{"hypothesis"}
		draft["metadata"] = object{"difference": "", "test": ""}
		if base != "" {
			link("builds_on", "Closest work or starting point.")
		}
	default:
		if text := source["swarm.json"]; text != "" {
			record, err := parseObject([]byte(text))
			if err != nil {
				return nil, err
			}
			if record.hasType("hypothesis") {
				link("tests", "Describe which prediction this tests.")
			}
		}
	}
	files["swarm.json"] = string(jsonBytes(draft)) + "\n"
	if err := g.rememberDraft(id, a["base"], files, research && base != ""); err != nil {
		return nil, err
	}
	if _, err := g.workspace("snapshot", object{"oid": a["base"], "files": files, "index": research}); err != nil {
		return nil, err
	}
	return result, g.check()
}

func (g *gitRepo) checkout(tip string, beforeFetch func() error) (object, error) {
	if !oid.MatchString(tip) || tip == g.info.str("instructions") || g.guest.root != "/work/fetches/"+tip {
		return nil, errors.New("Select a published contribution")
	}
	existing, err := g.workspace("probe", nil)
	if err != nil {
		return nil, err
	}
	if !existing {
		if err := beforeFetch(); err != nil {
			return nil, err
		}
		if err := g.fetch(tip); err != nil {
			return nil, err
		}
		snapshot, err := g.snapshot(tip)
		if err != nil {
			return nil, err
		}
		if _, err := g.workspace("snapshot", object{"oid": tip, "files": snapshot.Files, "index": true}); err != nil {
			return nil, err
		}
		if err := g.check(); err != nil {
			return nil, err
		}
	}
	return object{"path": g.guest.root, "oid": tip, "existing": existing}, nil
}

func (g *gitRepo) preflight(s object, tip string) (map[string]string, error) {
	if err := g.check(); err != nil {
		return nil, err
	}
	snap, err := g.snapshot(tip)
	if err != nil {
		return nil, err
	}
	header, _, _ := strings.Cut(snap.Commit, "\n\n")
	h := strings.Split(header, "\n")
	count := 3
	if s["base"] != nil {
		count = 4
	}
	if len(h) != count || count == 4 && h[1] != "parent "+s.str("base") || !strings.HasPrefix(h[count-2], "author ") || !strings.HasPrefix(h[count-1], "committer ") {
		return nil, errors.New("Expected exactly one commit on this base. Use openswarm squash explicitly for longer experiments.")
	}
	if g.info["filePolicy"] != nil && !g.info.flag("lfsWrites") {
		for name := range snap.Files {
			if strings.HasPrefix(name, "data/") {
				return nil, errors.New("LFS writes are paused for this mission")
			}
		}
	}
	if snap.Files["swarm.json"] == "" {
		return nil, errors.New("Missing mission files")
	}
	for name := range g.info.obj("draft") {
		if snap.Files[name] == "" {
			return nil, errors.New("Missing mission files")
		}
	}
	head, err := g.head()
	if err != nil {
		return nil, err
	}
	status, err := g.run("status", "--porcelain", "--untracked-files=normal")
	if err != nil {
		return nil, err
	}
	if head != tip || status != "" {
		return nil, errors.New("Commit or move dirty files before pushing")
	}
	return snap.Files, nil
}

func (g *gitRepo) reportDraft(scope any) object {
	types := []string{"analysis"}
	if g.info.str("slug") == "beyond-neptune" {
		// Leave the method to the researcher once the investigation is complete.
		types = []string{}
	}
	return object{"v": 1, "types": types, "scope": scope, "summary": "", "links": []object{}}
}

func (g *gitRepo) nextDraft(s object, tip string) error {
	draft := string(jsonBytes(g.reportDraft(s["scope"]))) + "\n"
	if err := g.rememberDraft(s.str("id"), tip, map[string]string{"swarm.json": draft}, true); err != nil {
		return err
	}
	_, err := g.workspace("draft", object{"oid": tip, "draft": draft})
	return err
}

func (g *gitRepo) squash(s object, tip, tree string) (object, error) {
	if err := g.check(); err != nil {
		return nil, err
	}
	head, err := g.head()
	if err != nil {
		return nil, err
	}
	status, err := g.run("status", "--porcelain")
	if err != nil {
		return nil, err
	}
	base := s.str("base")
	if s["pending"] != nil || !oid.MatchString(tip) || s["base"] != nil && !oid.MatchString(base) || tree != "" && !oid.MatchString(tree) || head != tip || status != "" {
		return nil, errors.New("Use a clean worktree without pending publication")
	}
	if base != "" {
		if _, err := g.run("merge-base", "--is-ancestor", base, tip); err != nil {
			return nil, err
		}
	}
	original := "refs/swarm/local/" + newID()
	if err := g.remember(original, tip); err != nil {
		return nil, err
	}
	if _, err := g.run("update-ref", original, tip, strings.Repeat("0", 40)); err != nil {
		return nil, err
	}
	if tree == "" {
		raw, err := g.run("rev-parse", tip+"^{tree}")
		if err != nil {
			return nil, err
		}
		tree = strings.TrimSpace(raw)
	}
	if !oid.MatchString(tree) {
		return nil, errors.New("Invalid consolidated tree")
	}
	args := []string{"commit-tree", tree}
	if base != "" {
		args = append(args, "-p", base)
	}
	raw, err := g.run(append(args, "-m", "Consolidate unpublished experiment")...)
	if err != nil {
		return nil, err
	}
	next := strings.TrimSpace(raw)
	if !oid.MatchString(next) {
		return nil, errors.New("Invalid consolidated commit")
	}
	if _, err := g.run("update-ref", "HEAD", next, tip); err != nil {
		return nil, err
	}
	return object{"tip": next, "original": original}, nil
}
