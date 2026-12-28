package main

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

type limits struct {
	CPUs     int `json:"cpus"`
	Memory   int `json:"memoryMiB"`
	Disk     int `json:"diskGiB"`
	Idle     int `json:"idleSeconds"`
	Lifetime int `json:"lifetimeSeconds"`
	Command  int `json:"commandSeconds"`
}

var defaults = limits{CPUs: 2, Memory: 4096, Disk: 20, Idle: 300, Lifetime: 7200, Command: 900}

func (l limits) valid() bool {
	return l.CPUs >= 1 && l.CPUs <= 32 && l.Memory >= 1024 && l.Memory <= 65536 && l.Disk >= 1 && l.Disk <= 512 && l.Idle > 0 && l.Idle <= defaults.Idle && l.Lifetime > 0 && l.Lifetime <= defaults.Lifetime && l.Command > 0 && l.Command <= defaults.Command
}

func (l limits) resized(f map[string]string) (limits, error) {
	if s := f["cpus"]; s != "" {
		n, err := positive(s, min(32, runtime.NumCPU()))
		if err != nil {
			return l, errors.New("Choose a positive whole number of available CPUs, up to 32")
		}
		l.CPUs = n
	}
	if s := f["memory"]; s != "" {
		v, ok := strings.CutSuffix(s, "GiB")
		n, err := positive(v, 64)
		if !ok || err != nil {
			return l, errors.New("Specify memory in GiB, between 1GiB and 64GiB")
		}
		l.Memory = n * 1024
	}
	if s := f["disk"]; s != "" {
		v, ok := strings.CutSuffix(s, "GiB")
		n, err := positive(v, 512)
		if !ok || err != nil || n < l.Disk {
			return l, errors.New("A mission disk can only grow, up to 512GiB")
		}
		l.Disk = n
	}
	return l, nil
}

func (h nativeHost) Create(ctx context.Context, name string, l limits, probe bool) (machine, error) {
	network := msb.NetworkPolicy.FromProfiles(msb.NetworkProfilePublic)
	network.DNS = &msb.DNSConfig{RebindProtection: new(true)}
	opts := []msb.SandboxOption{
		msb.WithImage(imageName()), msb.WithRegistryAnonymous(),
		msb.WithRootDisk(msb.RootDisk.Managed(uint32(l.Disk * 1024))),
		msb.WithCPUs(uint8(l.CPUs)), msb.WithMaxCPUs(uint8(l.CPUs)),
		msb.WithMemory(uint32(l.Memory)), msb.WithMaxMemory(uint32(l.Memory)),
		msb.WithNestedVirt(false), msb.WithEphemeral(probe),
		msb.WithSecurityProfile(msb.SecurityProfileRestricted), msb.WithDeploymentProfile(msb.DeploymentProfileMultiTenant),
		msb.WithLabel("openswarm", name), msb.WithUser("1000:1000"),
		msb.WithIdleTimeout(time.Duration(l.Idle) * time.Second), msb.WithMaxDuration(time.Duration(l.Lifetime) * time.Second),
		msb.WithNetwork(network),
	}
	if !probe {
		opts = append(opts, msb.WithDetached())
	}
	s, err := h.local.Create(ctx, name, opts...)
	if err != nil {
		return nil, err
	}
	return nativeMachine{s}, nil
}

// All pinned SDK defaults, including the full network policy, are part
// of the allowlist. Reject new, redacted and unavailable settings alike.
//
//go:embed guest_policy.json
var guestPolicy []byte

func (l limits) expected(name string, probe bool) object {
	config, err := parseObject(guestPolicy)
	if err != nil {
		panic("Invalid embedded VM policy")
	}
	config["name"] = name
	config.obj("spec").merge(object{
		"name":      name,
		"image":     object{"Oci": object{"reference": imageName(), "root_disk": object{"kind": "managed", "size_mib": l.Disk * 1024}}},
		"resources": object{"cpus": l.CPUs, "max_cpus": l.CPUs, "memory_mib": l.Memory, "max_memory_mib": l.Memory, "nested_virt": false},
		"lifecycle": object{"ephemeral": probe, "idle_timeout_secs": l.Idle, "max_duration_secs": l.Lifetime},
		"labels":    object{"openswarm": name},
	})
	return config
}

func (l limits) verify(s machine, probe bool) error {
	raw, err := s.ConfigJSON(context.Background())
	if err != nil {
		return err
	}
	cfg, err := parseObject([]byte(raw))
	if err != nil || s.ContextKind() != msb.ContextLocal || !bytes.Equal(jsonBytes(cfg), jsonBytes(l.expected(s.Name(), probe))) {
		return errors.New("VM policy mismatch. Preserve the disk and inspect the local installation.")
	}
	return nil
}

func (l limits) capacity(s machine) (object, error) {
	const script = `import os,json
s=os.statvfs("/")
print(json.dumps([os.getuid(),os.getgid(),len(os.sched_getaffinity(0)),int(open("/proc/meminfo").readline().split()[1]),s.f_blocks*s.f_frsize]))`
	out, err := toolCommand(s, "/usr/local/bin/python3", []string{"-ISB", "-c", script}, "1000:1000", 8*time.Second, nil)
	if err != nil {
		return nil, err
	}
	var v []int64
	if decode(out, &v) != nil || len(v) != 5 {
		return nil, errors.New("VM resource probe failed")
	}
	mem, disk := int64(l.Memory)*1024, int64(l.Disk)*1024*MiB
	if v[0] != 1000 || v[1] != 1000 || v[2] != int64(l.CPUs) || v[3] > mem || v[3]*5 < mem*4 || v[4] > disk || v[4]*5 < disk*4 {
		return nil, errors.New("Guest identity or resource limits differ from the requested settings")
	}
	return object{"cpus": l.CPUs, "memoryBytes": v[3] * 1024, "diskBytes": v[4]}, nil
}

func toolCommand(s machine, cmd string, args []string, user string, timeout time.Duration, input []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	status, err := s.Status(ctx)
	if err != nil || s.ContextKind() != msb.ContextLocal || status != "running" {
		return nil, errors.New("Expected a running local VM")
	}
	job, err := s.startJob(ctx, cmd, args, user, guestOptions{cwd: "/", timeout: timeout, input: input})
	if err != nil {
		return nil, err
	}
	defer job.Close()
	var out []byte
	for {
		event, err := job.Recv(ctx)
		if err != nil {
			return nil, err
		}
		switch event.Kind {
		case msb.ExecEventStdout, msb.ExecEventStderr:
			if len(out)+len(event.Data) > 64*1024 {
				_ = job.Kill(ctx)
				return nil, errors.New("Excessive guest setup output")
			}
			out = append(out, event.Data...)
		case msb.ExecEventExited:
			if event.ExitCode != 0 {
				return nil, fmt.Errorf("Guest setup failed (%d). %s", event.ExitCode, sanitize(string(out[max(0, len(out)-600):])))
			}
			return out, nil
		case msb.ExecEventFailed, msb.ExecEventStdinError, msb.ExecEventDone:
			return nil, errors.New("Guest setup interrupted")
		}
	}
}

func stopped(status msb.SandboxStatus) bool {
	return status == "created" || status == "stopped" || status == "crashed"
}

func checkCapacity(local sandboxHost, name string) error {
	ctx := context.Background()
	page, err := local.List(ctx)
	if err != nil {
		return err
	}
	for _, s := range page {
		if s.Name() == name {
			continue
		}
		status, err := s.Status(ctx)
		if err != nil {
			return err
		}
		if !stopped(status) {
			return errors.New("Another mission VM is busy. Wait or stop it before starting this mission.")
		}
	}
	return nil
}

func setupProbe(local sandboxHost, root string) (out object, err error) {
	release, err := reserve(filepath.Join(root, "lifecycle"), normalWait)
	if err != nil {
		return nil, err
	}
	if err = checkCapacity(local, ""); err != nil {
		release()
		return nil, err
	}
	l := defaults
	l.Idle = 30
	l.Lifetime = 120
	s, err := local.Create(context.Background(), "check-"+newID()[:8], l, true)
	release()
	if err != nil {
		return nil, err
	}
	defer func() {
		err = errors.Join(err, s.Destroy(context.Background(), msb.WithDestroyTimeout(10*time.Second)))
	}()
	if err = l.verify(s, true); err != nil {
		return nil, err
	}
	return l.capacity(s)
}
