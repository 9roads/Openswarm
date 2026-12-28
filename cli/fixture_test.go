package main

// Trusted fixtures only. This file is excluded from all participant builds.
// Exercise the same session locks and command paths against isolated test
// disks. No mission program, shell or arbitrary participant command can run.

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

type fixtureHost struct {
	base    string
	helpers string
	fault   string
}

type fixtureVM struct {
	host *fixtureHost
	name string
}

type fixtureState struct {
	ID      string
	Status  msb.SandboxStatus
	Updated time.Time
	Limits  limits
	Config  object
}

func (h *fixtureHost) capacity(_, _ int) (object, error) { return object{}, nil }

func (h *fixtureHost) Get(_ context.Context, name string) (machine, error) {
	if !diskName.MatchString(name) {
		return nil, errors.New("Unexpected test disk")
	}
	s := &fixtureVM{h, name}
	if !exists(s.path()) {
		return nil, &msb.Error{Kind: msb.ErrSandboxNotFound, Message: "Missing fixture VM"}
	}
	return s, nil
}

func (h *fixtureHost) List(ctx context.Context) ([]machine, error) {
	entries, err := os.ReadDir(h.base)
	if err != nil {
		return nil, err
	}
	var a []machine
	for _, d := range entries {
		if !diskName.MatchString(d.Name()) {
			continue
		}
		s, err := h.Get(ctx, d.Name())
		if err != nil {
			return nil, err
		}
		a = append(a, s)
	}
	return a, nil
}

func (h *fixtureHost) StartDetached(ctx context.Context, name string) (machine, error) {
	m, err := h.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	return m, m.(*fixtureVM).set("running")
}

func (h *fixtureHost) Create(_ context.Context, name string, l limits, probe bool) (machine, error) {
	if !diskName.MatchString(name) || probe {
		return nil, errors.New("Unsupported test disk")
	}
	s := &fixtureVM{h, name}
	if err := os.Mkdir(s.path(), 0700); err != nil {
		return nil, err
	}
	for _, d := range []string{"attempts", "fetches", "homes"} {
		if err := os.MkdirAll(filepath.Join(s.path(), "work", d), 0700); err != nil {
			return nil, err
		}
	}
	return s, s.save(fixtureState{newID(), "running", time.Now(), l, l.expected(name, false)})
}

func (s *fixtureVM) path() string { return filepath.Join(s.host.base, s.name) }

func (s *fixtureVM) state() fixtureState {
	var r fixtureState
	if err := readState(filepath.Join(s.path(), "state"), &r); err != nil {
		panic(err)
	}
	return r
}

func (s *fixtureVM) save(r fixtureState) error { return save(filepath.Join(s.path(), "state"), r) }

func (s *fixtureVM) set(status msb.SandboxStatus) error {
	r := s.state()
	r.Status = status
	r.Updated = time.Now()
	return s.save(r)
}

func (s *fixtureVM) ID() string                   { return s.state().ID }
func (s *fixtureVM) Name() string                 { return s.name }
func (s *fixtureVM) ContextKind() msb.ContextKind { return msb.ContextLocal }

func (s *fixtureVM) Info(context.Context) (*msb.SandboxInfo, error) {
	r := s.state()
	return &msb.SandboxInfo{ID: r.ID, Name: s.name, Status: r.Status, UpdatedAt: &r.Updated}, nil
}

func (s *fixtureVM) Status(context.Context) (msb.SandboxStatus, error) { return s.state().Status, nil }

func (s *fixtureVM) StorageUsage(context.Context) (*msb.StorageItemUsage, error) {
	return &msb.StorageItemUsage{}, nil
}

func (s *fixtureVM) Metrics(context.Context) (*msb.Metrics, error) { return &msb.Metrics{}, nil }

func (s *fixtureVM) ConfigJSON(context.Context) (string, error) {
	return string(jsonBytes(s.state().Config)), nil
}

func (s *fixtureVM) Modify(_ context.Context, change msb.ModifyOptions) (*msb.SandboxModificationPlan, error) {
	if !change.DryRun {
		r := s.state()
		r.Limits.CPUs = int(change.CPUs)
		r.Limits.Memory = int(change.MemoryMiB)
		if change.RootDiskSizeMiB != 0 {
			r.Limits.Disk = int(change.RootDiskSizeMiB) / 1024
		}
		r.Config = r.Limits.expected(s.name, false)
		if err := s.save(r); err != nil {
			return nil, err
		}
	}
	return &msb.SandboxModificationPlan{Applied: !change.DryRun}, nil
}

func (s *fixtureVM) OwnsLifecycle() (bool, error)                  { return false, nil }
func (s *fixtureVM) Detach(context.Context) error                  { return nil }
func (s *fixtureVM) Resume(context.Context) error                  { return s.set("running") }
func (s *fixtureVM) Stop(context.Context, ...msb.StopOption) error { return s.set("stopped") }
func (s *fixtureVM) Kill(context.Context, ...msb.KillOption) error { return s.set("stopped") }

func (s *fixtureVM) Destroy(context.Context, ...msb.DestroyOption) error {
	return os.RemoveAll(s.path())
}

type stubProcess struct {
	process
	events []*msb.ExecEvent
	err    error
	killed bool
}

func (p *stubProcess) Recv(context.Context) (*msb.ExecEvent, error) {
	if len(p.events) == 0 {
		if p.err != nil {
			return nil, p.err
		}
		return nil, io.EOF
	}
	e := p.events[0]
	p.events = p.events[1:]
	return e, nil
}

func (p *stubProcess) Close() error                      { return nil }
func (p *stubProcess) Kill(context.Context) error        { p.killed = true; return nil }
func (p *stubProcess) Wait(context.Context) (int, error) { return 0, p.err }

func outputJob(b []byte) *job {
	return &job{process: &stubProcess{events: []*msb.ExecEvent{{Kind: msb.ExecEventStdout, Data: b}, {Kind: msb.ExecEventExited}}}}
}

func (s *fixtureVM) startJob(ctx context.Context, cmd string, args []string, user string, opt guestOptions) (*job, error) {
	if cmd == "/usr/local/bin/python3" && opt.cwd == "/" && user == "1000:1000" {
		l := s.state().Limits
		return outputJob(jsonBytes([]int{1000, 1000, l.CPUs, l.Memory * 1024, l.Disk * 1024 * MiB})), nil
	}
	if cmd == "/usr/bin/env" && opt.cwd == "/" && oneOf(user, "0:0", "1000:1000") {
		if s.host.fault == "verify-helpers" && user == "1000:1000" {
			return nil, errors.New("verification interrupted")
		}
		return outputJob(jsonBytes(object{"python": pythonVersion, "image": imageName(), "uv": uvVersion, "git": "git fixture", "lfs": "git-lfs fixture", "rg": "rg fixture"})), nil
	}
	if cmd != "/usr/bin/env" || user != "1000:1000" {
		return nil, errors.New("Unreviewed fixture operation")
	}
	return fixtureJob(ctx, s.host, s.path(), args, opt)
}

var (
	fixturePath  = regexp.MustCompile(`^/work(/[a-zA-Z0-9._-]+)*$`)
	fixtureIndex = regexp.MustCompile(`^/work/homes/[a-f0-9-]{36}/swarm-index-[a-f0-9-]{36}$`)
	fixtureCache = regexp.MustCompile(`^/work/repo/\.git/lfs/objects/[a-f0-9]{2}/[a-f0-9]{2}/[a-f0-9]{64}$`)
	fixtureGit   = regexp.MustCompile(`^(add (-A|-- (swarm.json (track.json|grid.json evidence.json)|data/survey/field-17.fits))|commit -qm [\w .-]{1,120}|rev-parse (HEAD\^?|refs/swarm/local/[a-f0-9-]{36}|[0-9a-f]{40})|(show|cat-file -s) HEAD:(data/survey/field-17.fits|evidence.json)|ls-files|rev-list --parents -1 HEAD|config --local --list|status --porcelain|ls-tree --name-only HEAD|for-each-ref --format=%\(objectname\) refs/swarm/local)$`)
)

func testPath(disk, name string) string {
	if !fixturePath.MatchString(name) || filepath.Clean(name) != name {
		panic("Unreviewed test path")
	}
	return filepath.Join(disk, name)
}

func reviewedExec(args []string, disk string) []string {
	if len(args) == 0 {
		panic("Missing fixture argv")
	}
	switch args[0] {
	case "git":
		if fixtureGit.MatchString(strings.Join(args[1:], " ")) {
			return append([]string{"/usr/bin/git"}, args[1:]...)
		}
	case "rm":
		if slices.Equal(args[1:], []string{"observation.json"}) {
			return []string{"/bin/rm", "observation.json"}
		}
	case "sha256sum":
		if slices.Equal(args[1:], []string{"scratch/download.bin"}) {
			return args
		}
	case "mv":
		if slices.Equal(args[1:], []string{"scratch/oversized.bin", "evidence.json"}) {
			return []string{"/bin/mv", args[1], args[2]}
		}
		if len(args) == 3 {
			both := slices.Sorted(slices.Values(args[1:]))
			if fixtureCache.MatchString(both[0]) && both[1] == both[0]+".hold" {
				return []string{"/bin/mv", testPath(disk, args[1]), testPath(disk, args[2])}
			}
		}
	}
	panic("Only reviewed contract calls can use the SDK fixture")
}

func fixtureCommand(h *fixtureHost, disk string, argv []string) []string {
	args := argv[1:]
	switch argv[0] {
	case "/usr/bin/timeout":
		if len(args) >= 5 && slices.Equal(args[:3], []string{"-k", "2s", "--"}) {
			return reviewedExec(args[4:], disk)
		}
	case "/usr/bin/git":
		if len(args) > 10 && slices.Equal(args[:10], []string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "credential.helper=", "-c", "protocol.allow=never", "-c", "submodule.recurse=false"}) &&
			oneOf(args[10], "rev-parse", "rev-list", "ls-files", "ls-tree", "cat-file", "status", "merge-base", "update-ref", "commit-tree", "hash-object", "read-tree", "update-index", "write-tree", "config", "diff") {
			return argv
		}
	case "/usr/bin/git-lfs":
		if slices.Equal(args, []string{"version"}) {
			return []string{"git-lfs", "version"}
		}
	case "/bin/rm":
		if len(args) == 3 && args[0] == "-f" && args[1] == "--" && fixtureIndex.MatchString(args[2]) {
			return []string{"/bin/rm", "-f", "--", testPath(disk, args[2])}
		}
	case "/opt/openswarm/bin/python3":
		if len(args) < 4 || args[0] != "-I" || args[1] != "-B" {
			break
		}
		helper, action, params := args[2], args[3], args[4:]
		switch helper {
		case "/opt/openswarm/git_workspace.py":
			if len(params) != 3 || !oneOf(action, "init", "check", "probe", "snapshot", "draft", "inspect") {
				panic("Unexpected workspace call")
			}
			for k, v := range params {
				params[k] = testPath(disk, v)
			}
		case "/opt/openswarm/git_bridge.py":
			if !oneOf(action, "fetch", "push") || len(params) != 2 || !oid.MatchString(params[0]) {
				panic("Unexpected bridge call")
			}
		case "/opt/openswarm/transfer.py":
			if !oneOf(action, "read", "probe", "receive") {
				panic("Unexpected transfer call")
			}
			params[0] = testPath(disk, params[0])
		case "/opt/openswarm/files.py":
			if !oneOf(action, "read", "ls", "write", "edit", "clean", "patch") {
				panic("Unexpected files call")
			}
			fields, err := parseObject([]byte(params[0]))
			if err != nil {
				panic(err)
			}
			for _, k := range []string{"root", "home"} {
				fields[k] = testPath(disk, fields.str(k))
			}
			params[0] = string(jsonBytes(fields))
		default:
			panic("Unreviewed test script")
		}
		args[2] = filepath.Join(h.helpers, filepath.Base(helper))
		return append([]string{"python3"}, args...)
	}
	panic("Unreviewed fixture command")
}

type childProcess struct {
	cmd    *exec.Cmd
	events chan *msb.ExecEvent
	done   chan struct{}
	cancel context.CancelFunc
	exit   int
}

type eventWriter struct {
	ctx    context.Context
	stream chan *msb.ExecEvent
	kind   msb.ExecEventKind
}

func (w eventWriter) Write(b []byte) (int, error) {
	// Deliberately split every header across events.
	n := len(b)
	for _, part := range [][]byte{b[:min(n, 2)], b[min(n, 2):]} {
		if len(part) > 0 {
			select {
			case w.stream <- &msb.ExecEvent{Kind: w.kind, Data: bytes.Clone(part)}:
			case <-w.ctx.Done():
				return 0, w.ctx.Err()
			}
		}
	}
	return n, nil
}

func (p *childProcess) Recv(ctx context.Context) (*msb.ExecEvent, error) {
	select {
	case e, ok := <-p.events:
		if !ok {
			return nil, io.EOF
		}
		return e, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (p *childProcess) Wait(ctx context.Context) (int, error) {
	for {
		select {
		case <-p.done:
			return p.exit, nil
		case <-p.events:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
}

func (p *childProcess) Close() error               { p.cancel(); return nil }
func (p *childProcess) Kill(context.Context) error { p.cancel(); return nil }

func (p *childProcess) Signal(_ context.Context, n int) error {
	return p.cmd.Process.Signal(syscall.Signal(n))
}

func fixtureJob(ctx context.Context, h *fixtureHost, disk string, args []string, opt guestOptions) (*job, error) {
	if !slices.Equal(args[:2], []string{"-i", "--"}) {
		panic("Unexpected guest environment")
	}
	args = args[2:]
	env := []string{"PATH=/usr/bin:/bin:/sbin"}
	for len(args) > 0 {
		k, v, ok := strings.Cut(args[0], "=")
		if !ok {
			break
		}
		switch k {
		case "HOME":
			v = testPath(disk, v)
		case "GIT_INDEX_FILE":
			if !fixtureIndex.MatchString(v) {
				panic("Invalid index")
			}
			v = testPath(disk, v)
		case "PATH":
			args = args[1:]
			continue
		case "LANG", "GIT_TERMINAL_PROMPT", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_NO_REPLACE_OBJECTS", "GIT_LFS_SKIP_SMUDGE", "GIT_ALLOW_PROTOCOL":
		default:
			panic("Unexpected fixture environment")
		}
		env = append(env, k+"="+v)
		args = args[1:]
	}
	if !exists("/usr/bin/git-lfs") {
		if lfs, err := exec.LookPath("git-lfs"); err == nil && regexp.MustCompile(`^/[a-zA-Z0-9._/-]+/git-lfs$`).MatchString(lfs) {
			env = append(env, "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=filter.lfs.process", "GIT_CONFIG_VALUE_0="+lfs+" filter-process --skip")
		}
	}
	if h.fault == "no-lfs" && args[0] == "/usr/bin/git-lfs" {
		return nil, errors.New("Simulated missing Git LFS")
	}
	argv := fixtureCommand(h, disk, args)
	ctx, cancel := context.WithTimeout(ctx, opt.timeout)
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = testPath(disk, opt.cwd)
	cmd.Env = env
	p := &childProcess{cmd: cmd, events: make(chan *msb.ExecEvent, 8), done: make(chan struct{}), cancel: cancel}
	cmd.Stdout = eventWriter{ctx, p.events, msb.ExecEventStdout}
	cmd.Stderr = eventWriter{ctx, p.events, msb.ExecEventStderr}
	j := &job{process: p}
	if opt.pipe {
		w, err := cmd.StdinPipe()
		if err != nil {
			cancel()
			return nil, err
		}
		j.stdin = w
	} else {
		cmd.Stdin = bytes.NewReader(opt.input)
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("Fixture process failed: %w", err)
	}
	go func() {
		_ = cmd.Wait()
		p.exit = cmd.ProcessState.ExitCode()
		select {
		case p.events <- &msb.ExecEvent{Kind: msb.ExecEventExited, ExitCode: p.exit}:
		case <-ctx.Done():
		}
		close(p.done)
		close(p.events)
		cancel()
	}()
	return j, nil
}
