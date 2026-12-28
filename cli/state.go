package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// All paths start at the canonical home, never a repository or a path from
// the guest. Check the nearest existing parent before creating descendants.
func privateDir(path string) error {
	parent := path
	for {
		_, err := os.Lstat(parent)
		if !errors.Is(err, os.ErrNotExist) {
			if err != nil {
				return err
			}
			break
		}
		if filepath.Dir(parent) == parent {
			return errors.New("Invalid OpenSwarm state directory")
		}
		parent = filepath.Dir(parent)
	}
	unsafe := errors.New("Expected a private OpenSwarm state directory owned by this user")
	if actual, err := filepath.EvalSymlinks(parent); err != nil || actual != parent {
		return unsafe
	}
	if err := os.MkdirAll(path, 0700); err != nil {
		return err
	}
	stat, err := os.Lstat(path)
	if err != nil || !stat.IsDir() || !private(stat) {
		return unsafe
	}
	if actual, err := filepath.EvalSymlinks(path); err != nil || actual != path {
		return unsafe
	}
	return nil
}

func private(stat os.FileInfo) bool {
	return stat.Sys().(*syscall.Stat_t).Uid == uint32(os.Getuid()) && stat.Mode().Perm()&0077 == 0
}

func exists(path string) bool { _, err := os.Lstat(path); return !errors.Is(err, os.ErrNotExist) }

func readState(path string, dst any) error {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return errors.New("Missing or unsafe private OpenSwarm state")
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() || !private(stat) || stat.Size() > maxJSON || stat.Sys().(*syscall.Stat_t).Nlink != 1 {
		return errors.New("Missing or unsafe private OpenSwarm state")
	}
	b, err := bounded(f, maxJSON)
	if err != nil {
		return err
	}
	return decode(b, dst)
}

func readRecord(path string) (object, error) {
	var o object
	if err := readState(path, &o); err != nil {
		return nil, err
	}
	if o == nil {
		return nil, errors.New("Invalid private OpenSwarm state")
	}
	return o, nil
}

func save(path string, v any) error {
	b := append(jsonBytes(v), '\n')
	if len(b) > maxJSON {
		return errors.New("Private OpenSwarm state too large")
	}
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// Publish a nonempty directory atomically. Only remove the exact observed
// owner's marker. A new process racing stale-lock recovery keeps its lock.
var busy = problem("busy", "Workspace or investigation checkout in progress. Retry after it finishes.")
var ownerMarker = regexp.MustCompile(`^[1-9][0-9]*-[0-9a-f-]{36}$`)

func clearLock(dir, token string) {
	if err := syscall.Unlink(filepath.Join(dir, token)); err == nil || errors.Is(err, syscall.ENOENT) {
		_ = syscall.Rmdir(dir)
	}
}

func lock(path string) (func(), error) {
	token := strconv.Itoa(os.Getpid()) + "-" + newID()
	draft, err := os.MkdirTemp(filepath.Dir(path), filepath.Base(path)+".*")
	if err != nil {
		return nil, err
	}
	if err = os.WriteFile(filepath.Join(draft, token), nil, 0600); err != nil {
		_ = os.Remove(draft)
		return nil, err
	}
	if info, err := os.Lstat(path); err == nil && info.IsDir() {
		if entries, err := os.ReadDir(path); err == nil && len(entries) == 1 && ownerMarker.MatchString(entries[0].Name()) {
			old := entries[0].Name()
			p, _, _ := strings.Cut(old, "-")
			if pid, err := strconv.ParseInt(p, 10, 32); err == nil && syscall.Kill(int(pid), 0) == syscall.ESRCH {
				clearLock(path, old)
			}
		}
	}
	if err = syscall.Rename(draft, path); err != nil {
		clearLock(draft, token)
		if err == syscall.EEXIST || err == syscall.ENOTEMPTY || err == syscall.ENOENT {
			return nil, busy
		}
		return nil, err
	}
	return func() { clearLock(path, token) }, nil
}

const normalWait = 15 * time.Second

func reserve(path string, wait time.Duration) (func(), error) {
	until := time.Now().Add(wait)
	for {
		done, err := lock(path)
		if err != busy || time.Now().After(until) {
			return done, err
		}
		time.Sleep(80 * time.Millisecond)
	}
}

type locks []func()

func (l *locks) acquire(path string, wait time.Duration) error {
	unlock, err := reserve(path, wait)
	if err != nil {
		return err
	}
	*l = append(*l, unlock)
	return nil
}

func (l locks) release() {
	for i := len(l) - 1; i >= 0; i-- {
		l[i]()
	}
}

type registration struct {
	API    string `json:"api"`
	Slug   string `json:"slug"`
	URL    string `json:"url"`
	ID     string `json:"id"`
	Owner  string `json:"owner"`
	Policy string `json:"policy"`
	Name   string `json:"name"`
	Joined bool   `json:"joined"`
}

type registry struct{ root, origin, owner, agent, profile string }
type project struct {
	registry
	record       registration
	dir, journal string
}

var diskName = regexp.MustCompile(`^os-[a-f0-9]{24}$`)

func (r registry) preference() string {
	key := []string{r.origin, r.owner}
	if r.profile != "" {
		key = append(key, r.profile)
	}
	return filepath.Join(r.root, "default-"+digest(jsonBytes(key)))
}

func (r registry) workspace(row registration) *project {
	dir := filepath.Join(r.root, "workspaces", row.ID)
	journal := dir
	if r.profile != "" {
		journal = filepath.Join(dir, "agent-"+r.profile)
	}
	return &project{r, row, dir, journal}
}

func (r registry) all(allAccounts bool) ([]*project, error) {
	root := filepath.Join(r.root, "workspaces")
	if !exists(root) {
		return nil, nil
	}
	if err := privateDir(root); err != nil {
		return nil, err
	}
	dirs, err := os.ReadDir(root)
	if err != nil {
		return nil, err
	}
	var rows []*project
	for _, d := range dirs {
		id := d.Name()
		if !hash.MatchString(id) {
			continue
		}
		dir := filepath.Join(root, id)
		if err := privateDir(dir); err != nil {
			return nil, err
		}
		path := filepath.Join(dir, "registration")
		if !exists(path) {
			continue
		}
		var row registration
		if err := readState(path, &row); err != nil {
			return nil, err
		}
		if row.ID != id || fingerprint(row.API, row.Owner, row.Slug) != id || !uuid.MatchString(row.Owner) || !slug.MatchString(row.Slug) || !diskName.MatchString(row.Name) {
			return nil, errors.New("Invalid local VM registration")
		}
		p := r.workspace(row)
		if !allAccounts {
			if row.API != r.origin || row.Owner != r.owner || !exists(p.journal) {
				continue
			}
			if err := privateDir(p.journal); err != nil {
				return nil, err
			}
		}
		rows = append(rows, p)
	}
	return rows, nil
}

func (r registry) selected(rows []*project) (string, error) {
	file := r.preference()
	if !exists(file) {
		return "", nil
	}
	var name string
	if err := readState(file, &name); err != nil {
		return "", err
	}
	for _, p := range rows {
		if p.record.Name == name {
			return p.record.Slug, nil
		}
	}
	return "", nil
}

func (r registry) resolve(mission, attempt string, allowNew bool) (*project, error) {
	rows, err := r.all(false)
	if err != nil {
		return nil, err
	}
	if attempt != "" {
		if !uuid.MatchString(attempt) {
			return nil, errors.New("Expected a full attempt ID")
		}
		found := false
		for _, p := range rows {
			if !exists(p.path(attempt)) {
				continue
			}
			if found || mission != "" && mission != p.record.Slug {
				return nil, errors.New("Conflicting mission and attempt selectors")
			}
			found = true
			mission = p.record.Slug
		}
		if !allowNew && !found {
			return nil, errors.New("Unknown local attempt. Use openswarm resume ID.")
		}
	}
	if mission == "" {
		mission, err = r.selected(rows)
		if err != nil {
			return nil, err
		}
	}
	if mission == "" && len(rows) == 1 {
		return rows[0], nil
	}
	for _, p := range rows {
		if p.record.Slug == mission {
			return p, nil
		}
	}
	return nil, errors.New("Specify --mission SLUG or join the mission first")
}

func (r registry) list() (object, error) {
	rows, err := r.all(false)
	if err != nil {
		return nil, err
	}
	selected, err := r.selected(rows)
	if err != nil {
		return nil, err
	}
	out := object{"default": nil}
	out.put("default", selected)
	out.put("profile", r.profile)
	workspaces := []object{}
	for _, p := range rows {
		joined, err := p.joined()
		if err != nil {
			return nil, err
		}
		states, err := p.attempts()
		if err != nil {
			return nil, err
		}
		items := []object{}
		for _, s := range states {
			id := s.str("id")
			a := s.pick("id", "base", "outcome", "ready", "expiresAt", "scope")
			a.merge(object{"activeAgent": s.str("agent") == r.agent, "path": "/work/attempts/" + id, "pending": s["pending"] != nil})
			if file := p.path(id) + ".note"; exists(file) {
				var note string
				if err := readState(file, &note); err != nil {
					return nil, err
				}
				a["handoff"] = note
			}
			items = append(items, a)
		}
		workspaces = append(workspaces, object{"id": p.record.ID, "slug": p.record.Slug, "joined": joined, "attempts": items})
	}
	out["workspaces"] = workspaces
	return out, nil
}

func (r registry) register(info object) (*project, error) {
	policy, err := missionPolicy(info)
	if err != nil {
		return nil, err
	}
	mission := info.str("slug")
	id := fingerprint(r.origin, r.owner, mission)
	if err := privateDir(filepath.Join(r.root, "workspaces")); err != nil {
		return nil, err
	}
	release, err := reserve(filepath.Join(r.root, "register-"+id), normalWait)
	if err != nil {
		return nil, err
	}
	defer release()
	dir := filepath.Join(r.root, "workspaces", id)
	if err := privateDir(dir); err != nil {
		return nil, err
	}
	file := filepath.Join(dir, "registration")
	if !exists(file) {
		row := registration{API: r.origin, Slug: mission, URL: info.str("url"), ID: id, Owner: r.owner, Policy: policy, Name: "os-" + digest([]byte(newID()))[:24]}
		if err := save(file, row); err != nil {
			return nil, err
		}
	}
	if r.profile != "" {
		if err := privateDir(filepath.Join(dir, "agent-"+r.profile)); err != nil {
			return nil, err
		}
	}
	p, err := r.resolve(mission, "", false)
	if err != nil {
		return nil, err
	}
	return p, p.check(info)
}

func (p *project) members() ([]*project, error) {
	entries, err := os.ReadDir(p.dir)
	if err != nil {
		return nil, err
	}
	r := p.registry
	r.profile = ""
	members := []*project{r.workspace(p.record)}
	for _, entry := range entries {
		profile, ok := strings.CutPrefix(entry.Name(), "agent-")
		if !ok {
			continue
		}
		if !agentName.MatchString(profile) {
			return nil, errors.New("Invalid agent name")
		}
		r.profile = profile
		m := r.workspace(p.record)
		if err := privateDir(m.journal); err != nil {
			return nil, err
		}
		members = append(members, m)
	}
	return members, nil
}

func (p *project) current() error {
	var row registration
	if err := readState(filepath.Join(p.dir, "registration"), &row); err != nil {
		return err
	}
	if p.record.Joined && !row.Joined {
		return errors.New("VM identity changed. The original workspace will not be replaced.")
	}
	row.Joined = p.record.Joined
	if row != p.record {
		return errors.New("VM identity changed. The original workspace will not be replaced.")
	}
	return nil
}

func (p *project) joined() (bool, error) {
	if !p.record.Joined || p.profile == "" {
		return p.record.Joined, nil
	}
	file := filepath.Join(p.journal, "joined")
	if !exists(file) {
		return false, nil
	}
	var name string
	err := readState(file, &name)
	return name == p.record.Name, err
}

func (p *project) completeJoin() error {
	if err := p.current(); err != nil {
		return err
	}
	if !p.record.Joined {
		p.record.Joined = true
		if err := save(filepath.Join(p.dir, "registration"), p.record); err != nil {
			return err
		}
	}
	if p.profile != "" {
		return save(filepath.Join(p.journal, "joined"), p.record.Name)
	}
	return nil
}

func (p *project) registerLock() string { return filepath.Join(p.root, "register-"+p.record.ID) }

func (p *project) withRegistration(commit func() error) error {
	release, err := reserve(p.registerLock(), normalWait)
	if err != nil {
		return err
	}
	defer release()
	if err := p.current(); err != nil {
		return err
	}
	return commit()
}

func (p *project) check(info object) error {
	if err := p.current(); err != nil {
		return err
	}
	policy, err := missionPolicy(info)
	if err != nil {
		return err
	}
	if p.record.Slug != info.str("slug") || p.record.URL != info.str("url") || p.record.Policy != policy {
		return errors.New("Repository, policy or workspace changed. Check openswarm workspace.")
	}
	return nil
}

func (p *project) path(id string) string {
	if !uuid.MatchString(id) {
		panic("Unchecked attempt ID")
	}
	return filepath.Join(p.journal, "attempt-"+id)
}

func (p *project) state(id string) (object, error) {
	if !uuid.MatchString(id) {
		return nil, errors.New("Expected a full attempt ID")
	}
	file := p.path(id)
	s, err := readRecord(file)
	if err != nil {
		return nil, err
	}
	if s.str("id") != id || s.str("workspace") != p.record.ID || !uuid.MatchString(s.str("agent")) || s.integer("generation") < 0 || !s.has("base") || s["base"] != nil && !oid.MatchString(s.str("base")) {
		return nil, errors.New("Attempt registration changed")
	}
	if exists(file + ".lease") {
		lease, err := readRecord(file + ".lease")
		if err != nil {
			return nil, err
		}
		s.merge(lease.pick("expiresAt", "progress"))
	}
	return s, nil
}

func (p *project) attempts() ([]object, error) {
	entries, err := os.ReadDir(p.journal)
	if err != nil {
		return nil, err
	}
	var states []object
	for _, entry := range entries {
		id, ok := strings.CutPrefix(entry.Name(), "attempt-")
		if !ok || !uuid.MatchString(id) {
			continue
		}
		s, err := p.state(id)
		if err != nil {
			return nil, err
		}
		states = append(states, s)
	}
	return states, nil
}

func (p *project) choose(id string) (object, error) {
	if id == "" {
		states, err := p.attempts()
		if err != nil {
			return nil, err
		}
		var ids []string
		for _, s := range states {
			if s.str("agent") == p.agent {
				ids = append(ids, s.str("id"))
			}
		}
		if len(ids) != 1 {
			return nil, fmt.Errorf("Select --attempt ID. Available attempts: %s", coalesce(strings.Join(ids, ", "), "none"))
		}
		id = ids[0]
	}
	s, err := p.state(id)
	if err != nil {
		return nil, err
	}
	if s.str("agent") != p.agent {
		return nil, errors.New("This lease belongs to another device. No attempt was transferred.")
	}
	return s, nil
}

func (p *project) operation() (object, error) {
	path := filepath.Join(p.journal, "operation")
	if !exists(path) {
		return nil, nil
	}
	return readRecord(path)
}
