package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

const repo = "/work/repo"

type guestOptions struct {
	cwd     string
	env     map[string]string
	input   []byte
	pipe    bool
	max     int
	timeout time.Duration
}

type process interface {
	Recv(context.Context) (*msb.ExecEvent, error)
	Signal(context.Context, int) error
	Kill(context.Context) error
	Close() error
	Wait(context.Context) (int, error)
}

type job struct {
	process
	stdin io.WriteCloser
}

type guest struct {
	root, home string
	runtime    object
	deadline   time.Time
	command    time.Duration
	disk       func(int64) error
	start      func(context.Context, []string, guestOptions) (*job, error)
}

func (b *session) guest(attempt, source string) *guest {
	root := repo
	if attempt != "" {
		root = "/work/attempts/" + attempt
	}
	if source != "" {
		root = "/work/fetches/" + source
	}
	l := b.r.Limits
	return &guest{
		root: root, home: "/work/homes/" + coalesce(attempt, "mission"),
		runtime:  object{"cpus": l.CPUs, "memoryMiB": l.Memory, "diskGiB": l.Disk, "image": b.r.Image},
		deadline: time.UnixMilli(b.r.Started).Add(time.Duration(l.Lifetime) * time.Second),
		command:  time.Duration(l.Command) * time.Second,
		disk:     func(n int64) error { _, err := checkDisk(vmHome(b.vm.api), n); return err },
		start:    b.start,
	}
}

func (b *session) start(ctx context.Context, args []string, opt guestOptions) (*job, error) {
	// Recheck the boot ID under the same lock as stop/start. Never retain it
	// while waiting for the program, a transfer or a model decision.
	release, err := reserve(b.vm.life, normalWait)
	if err != nil {
		return nil, err
	}
	defer release()
	cur, err := b.vm.current(b.r)
	if err != nil {
		return nil, err
	}
	if !cur.Prepared || !cur.Provisioned || cur.Helpers != b.r.Helpers {
		return nil, errors.New("Guest preparation is incomplete. Check openswarm vm status.")
	}
	st, err := b.s.Status(ctx)
	if err != nil || st != "running" || b.s.ContextKind() != msb.ContextLocal {
		return nil, rejected("The VM stopped before dispatch. Check openswarm vm status.")
	}
	j, err := b.s.startJob(ctx, "/usr/bin/env", args, "1000:1000", opt)
	if err != nil {
		return nil, unknown("")
	}
	owns, err := b.s.OwnsLifecycle()
	if err != nil || owns && b.s.Detach(ctx) != nil {
		j.abort()
		return nil, unknown("")
	}
	return j, nil
}

func (j *job) abort() {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	_ = j.Kill(ctx)
	_ = j.Close()
}

const margin = 3500 * time.Millisecond

func (g *guest) budget() time.Duration {
	return min(g.command+margin, time.Until(g.deadline)-500*time.Millisecond).Truncate(time.Millisecond)
}

func (g *guest) stream(ctx context.Context, argv []string, opt guestOptions) (*job, error) {
	if len(argv) == 0 || argv[0] == "" || len(jsonBytes(argv)) > 96*1024 || opt.input != nil && opt.pipe {
		return nil, errors.New("Invalid guest arguments or input")
	}
	for _, v := range argv {
		if strings.ContainsRune(v, 0) || !utf8.ValidString(v) {
			return nil, errors.New("Invalid guest arguments or input")
		}
	}
	opt.timeout = min(opt.timeout, g.budget())
	if opt.timeout < time.Second {
		return nil, errors.New("VM lifetime exhausted. Inspect the previous outcome and run openswarm vm start.")
	}
	opt.cwd = coalesce(opt.cwd, g.root)
	env := map[string]string{"PATH": "/opt/openswarm/bin:/usr/local/bin:/usr/bin:/bin", "HOME": g.home, "LANG": "C.UTF-8", "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_LFS_SKIP_SMUDGE": "1", "GIT_ALLOW_PROTOCOL": ""}
	for k, v := range opt.env {
		env[k] = v
	}
	args := []string{"-i", "--"}
	for k, v := range env {
		args = append(args, k+"="+v)
	}
	return g.start(ctx, append(args, argv...), opt)
}

func writeChunks(w io.Writer, b []byte) error {
	for len(b) > 0 {
		n := min(65536, len(b))
		sent, err := w.Write(b[:n])
		if err != nil {
			return err
		}
		if sent != n {
			return io.ErrShortWrite
		}
		b = b[n:]
	}
	return nil
}

func (g *guest) run(argv []string, opt guestOptions) ([]byte, error) {
	if opt.max == 0 {
		opt.max = 4 * MiB
	}
	var input []byte
	if len(opt.input) > 65536 {
		input = opt.input
		opt.input = nil
		opt.pipe = true
	}
	if opt.timeout == 0 {
		opt.timeout = time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), min(opt.timeout, g.budget()))
	defer cancel()
	j, err := g.stream(ctx, argv, opt)
	if err != nil {
		return nil, err
	}
	exited := false
	defer func() {
		if !exited {
			j.abort()
		} else {
			_ = j.Close()
		}
	}()
	var sent chan error
	if input != nil {
		sent = make(chan error, 1)
		go func() { err := writeChunks(j.stdin, input); sent <- errors.Join(err, j.stdin.Close()) }()
	}
	var out, diagnostic []byte
	for {
		event, err := j.Recv(ctx)
		if err != nil {
			return nil, unknown("")
		}
		switch event.Kind {
		case msb.ExecEventStderr:
			diagnostic = append(diagnostic, event.Data[:min(2048-len(diagnostic), len(event.Data))]...)
		case msb.ExecEventStdout:
			if len(out)+len(event.Data) > opt.max {
				return nil, unknown("Guest output exceeded the limit. Check status and the affected files before retrying.")
			}
			out = append(out, event.Data...)
		case msb.ExecEventExited:
			exited = true
			if event.ExitCode != 0 {
				return nil, rejected(coalesce(strings.TrimSpace(sanitize(string(diagnostic))), fmt.Sprintf("Guest tool exited with code %d", event.ExitCode)))
			}
			if sent != nil {
				select {
				case err := <-sent:
					if err != nil {
						return nil, unknown("")
					}
				case <-ctx.Done():
					return nil, unknown("")
				}
			}
			return out, nil
		case msb.ExecEventFailed, msb.ExecEventDone, msb.ExecEventStdinError:
			return nil, unknown("")
		}
	}
}

func (g *guest) execute(argv []string, requested int) (object, error) {
	if len(argv) == 0 || argv[0] == "" || strings.HasPrefix(argv[0], "-") {
		return nil, rejected("Expected a guest program after exec --")
	}
	if requested < 1 || requested > int(g.command/time.Second) {
		return nil, rejected("Invalid timeout")
	}
	timeout := min(time.Duration(requested)*time.Second+margin, g.budget())
	if timeout < time.Second+margin {
		return nil, rejected("Too little VM lifetime remains. Stop and start the VM before running.")
	}
	seconds := int((timeout - margin) / time.Second)
	cmd := append([]string{"/usr/bin/timeout", "-k", "2s", "--", strconv.Itoa(seconds) + "s"}, argv...)
	ctx, cancel := context.WithTimeout(context.Background(), timeout+1500*time.Millisecond)
	defer cancel()
	j, err := g.stream(ctx, cmd, guestOptions{pipe: true, timeout: timeout})
	if err != nil {
		return nil, err
	}
	exit, err := j.forward(time.Duration(seconds)*time.Second, timeout)
	return object{"exit": exit}, err
}

type output struct {
	file     *os.File
	terminal bool
	tail     []byte
}

func (o *output) write(b []byte, flush bool) error {
	if o.terminal {
		data := append(o.tail, b...)
		end := len(data)
		if !flush {
			for i := len(data) - 1; i >= max(0, len(data)-utf8.UTFMax); i-- {
				if utf8.RuneStart(data[i]) {
					if !utf8.FullRune(data[i:]) {
						end = i
					}
					break
				}
			}
		}
		o.tail = append([]byte(nil), data[end:]...)
		b = []byte(terminalText(string(data[:end])))
	}
	_, err := o.file.Write(b)
	return err
}

// Bound host output backpressure independently of the SDK deadline. Only a
// terminal event confirms the result, even if a signal or kill was delivered.
func (j *job) forward(budget, deadline time.Duration) (int, error) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	signal.Ignore(syscall.SIGPIPE)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := time.Now()
	go func() {
		defer j.stdin.Close()
		_, _ = io.CopyBuffer(j.stdin, io.LimitReader(os.Stdin, 1<<62), make([]byte, 65536))
	}()
	type result struct {
		code int
		err  error
	}
	done := make(chan result, 1)
	go func() {
		stdout := output{file: os.Stdout, terminal: isTerminal(os.Stdout)}
		stderr := output{file: os.Stderr, terminal: isTerminal(os.Stderr)}
		for {
			event, err := j.Recv(ctx)
			if err != nil {
				done <- result{err: err}
				return
			}
			switch event.Kind {
			case msb.ExecEventExited:
				err = errors.Join(stdout.write(nil, true), stderr.write(nil, true))
				done <- result{event.ExitCode, err}
				return
			case msb.ExecEventStdout:
				err = stdout.write(event.Data, false)
			case msb.ExecEventStderr:
				err = stderr.write(event.Data, false)
			case msb.ExecEventFailed, msb.ExecEventDone:
				err = unknown("")
			}
			if err != nil {
				done <- result{err: err}
				return
			}
		}
	}()
	timer := time.NewTimer(deadline)
	defer timer.Stop()
	cancelled := false
	for {
		select {
		case r := <-done:
			if r.err != nil {
				j.abort()
				e := unknown("Guest termination was not confirmed. Inspect openswarm status and stop the VM before recovery.")
				if cancelled {
					e.exit = 130
				} else if msb.IsKind(r.err, msb.ErrExecTimeout) {
					e.exit = 124
				}
				return 0, e
			}
			_ = j.Close()
			if cancelled {
				return 130, nil
			}
			if r.code == 137 && time.Since(started) >= budget {
				return 124, nil
			}
			return r.code, nil
		case <-signals:
			if !cancelled {
				cancelled = true
				timer.Reset(2500 * time.Millisecond)
				go func() { _ = j.Signal(ctx, 2) }()
			}
		case <-timer.C:
			grace, end := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			defer end()
			go func() { _ = j.Kill(grace) }()
			exit := 124
			if cancelled {
				exit = 130
			}
			select {
			case r := <-done:
				_ = j.Close()
				if r.err == nil {
					return exit, nil
				}
			case <-grace.Done():
				cancel()
			}
			e := unknown("Guest termination was not confirmed. Inspect openswarm status and stop the VM before recovery.")
			e.exit = exit
			return 0, e
		}
	}
}
