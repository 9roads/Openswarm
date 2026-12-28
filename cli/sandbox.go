package main

import (
	"context"
	"errors"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

// Keep the local SDK behind the operations the workspace actually uses.
// There is one runtime provider in the executable. Trusted fixture providers
// can only be linked into Go test binaries.
type sandboxHost interface {
	Get(context.Context, string) (machine, error)
	StartDetached(context.Context, string) (machine, error)
	Create(context.Context, string, limits, bool) (machine, error)
	List(context.Context) ([]machine, error)
	capacity(int, int) (object, error)
}

type machine interface {
	ID() string
	Name() string
	ContextKind() msb.ContextKind
	Status(context.Context) (msb.SandboxStatus, error)
	Info(context.Context) (*msb.SandboxInfo, error)
	StorageUsage(context.Context) (*msb.StorageItemUsage, error)
	Metrics(context.Context) (*msb.Metrics, error)
	ConfigJSON(context.Context) (string, error)
	Modify(context.Context, msb.ModifyOptions) (*msb.SandboxModificationPlan, error)
	OwnsLifecycle() (bool, error)
	Detach(context.Context) error
	Resume(context.Context) error
	Stop(context.Context, ...msb.StopOption) error
	Kill(context.Context, ...msb.KillOption) error
	Destroy(context.Context, ...msb.DestroyOption) error
	startJob(context.Context, string, []string, string, guestOptions) (*job, error)
}

type nativeHost struct {
	local *msb.Sandboxes
	home  string
}

type nativeMachine struct{ *msb.Sandbox }

func (h nativeHost) Get(ctx context.Context, name string) (machine, error) {
	s, err := h.local.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	return nativeMachine{s}, nil
}

func (h nativeHost) StartDetached(ctx context.Context, name string) (machine, error) {
	s, err := h.local.StartDetached(ctx, name)
	if err != nil {
		return nil, err
	}
	return nativeMachine{s}, nil
}

func (h nativeHost) List(ctx context.Context) ([]machine, error) {
	page, err := h.local.List(ctx)
	if err != nil {
		return nil, err
	}
	if page.NextCursor != nil {
		return nil, errors.New("Too many registered VMs to verify. Inspect local storage.")
	}
	var disks []machine
	for _, s := range page.Sandboxes {
		disks = append(disks, nativeMachine{s})
	}
	return disks, nil
}

func (h nativeHost) capacity(mem, disk int) (object, error) { return checkHost(h.home, mem, disk) }

// ExecSink.Write uses a background context. Bound writes to the command
// deadline even when a guest stops draining its input.
type guestInput struct {
	*msb.ExecSink
	ctx context.Context
}

func (w guestInput) Write(data []byte) (int, error) {
	return w.WriteCtx(w.ctx, data)
}

func (s nativeMachine) startJob(ctx context.Context, cmd string, args []string, user string, opt guestOptions) (*job, error) {
	options := []msb.ExecOption{msb.WithExecUser(user), msb.WithExecCwd(opt.cwd), msb.WithExecTimeout(opt.timeout)}
	if opt.pipe {
		options = append(options, msb.WithExecStdinPipe())
	} else if opt.input != nil {
		options = append(options, msb.WithExecStdinBytes(opt.input))
	}
	h, err := s.ExecStream(ctx, cmd, args, options...)
	if err != nil {
		return nil, err
	}
	j := &job{process: h}
	if opt.pipe {
		sink := h.TakeStdin()
		if sink == nil {
			j.abort()
			return nil, unknown("")
		}
		j.stdin = guestInput{sink, ctx}
	}
	return j, nil
}
