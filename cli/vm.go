package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

type vmRecord struct {
	ID          string  `json:"id,omitempty"`
	Image       string  `json:"image"`
	Limits      limits  `json:"limits"`
	Changes     *limits `json:"changes,omitempty"`
	Manual      bool    `json:"manualStop"`
	Run         string  `json:"run,omitempty"`
	Started     int64   `json:"startedAt,omitempty"`
	Provisioned bool    `json:"provisioned,omitempty"`
	Prepared    bool    `json:"prepared,omitempty"`
	Helpers     string  `json:"helpers,omitempty"`
	Tools       object  `json:"tools,omitempty"`
}

type missionVM struct {
	confirm       func(string, string) error
	allWorkLocked bool
	api           *client
	p             *project
	local         sandboxHost
	life, file    string
}

func newVM(c *client, p *project) *missionVM {
	return &missionVM{confirm: confirm, api: c, p: p, life: filepath.Join(p.root, "lifecycle"), file: filepath.Join(p.dir, "vm")}
}

func (v *missionVM) ready(install bool) error {
	if v.local != nil {
		return nil
	}
	local, err := v.api.connect(v.api, install)
	if err != nil {
		return err
	}
	v.local = local
	return nil
}

func (v *missionVM) state() (vmRecord, error) {
	var r vmRecord
	if err := readState(v.file, &r); err != nil {
		return r, err
	}
	if !r.Limits.valid() || r.Changes != nil && !r.Changes.valid() {
		return r, errors.New("Invalid saved VM limits")
	}
	return r, nil
}

func (v *missionVM) identity(s machine, r vmRecord) error {
	if err := v.p.current(); err != nil {
		return err
	}
	if s.ContextKind() != msb.ContextLocal || s.Name() != v.p.record.Name || s.ID() == "" || r.ID != "" && s.ID() != r.ID {
		return errors.New("VM identity changed. The original workspace will not be replaced.")
	}
	return nil
}

func (v *missionVM) verify(s machine, r *vmRecord, persist bool) error {
	if err := v.identity(s, *r); err != nil {
		return err
	}
	if r.Image != imageName() {
		return errors.New("Guest image changed. Keep the existing disk and use its matching release.")
	}
	if r.Provisioned && (r.Tools.str("python") != pythonVersion || r.Tools.str("uv") != uvVersion) {
		return errors.New("Guest runtime changed. Keep the existing disk and use its matching release.")
	}
	if r.Changes == nil {
		return r.Limits.verify(s, false)
	}
	// An interrupted resize can only have left the original or the approved limits.
	if err := r.Changes.verify(s, false); err == nil {
		r.Limits = *r.Changes
	} else if err := r.Limits.verify(s, false); err != nil {
		return err
	}
	r.Changes = nil
	if persist {
		return save(v.file, r)
	}
	return nil
}

func (v *missionVM) current(r vmRecord) (vmRecord, error) {
	cur, err := v.state()
	if err != nil {
		return cur, err
	}
	if r.ID == "" || cur.ID != r.ID || r.Run == "" || cur.Run != r.Run || cur.Started != r.Started || cur.Manual {
		return cur, errors.New("VM session changed. Check openswarm vm status before retrying.")
	}
	return cur, nil
}

func (v *missionVM) status() (object, error) {
	r, err := v.state()
	if err != nil {
		return nil, err
	}
	if err := v.ready(false); err != nil {
		return nil, err
	}
	ctx := context.Background()
	s, err := v.local.Get(ctx, v.p.record.Name)
	if err != nil {
		return nil, err
	}
	if err := v.identity(s, r); err != nil {
		return nil, err
	}
	info, err := s.Info(ctx)
	if err != nil {
		return nil, err
	}
	storage, err := s.StorageUsage(ctx)
	if err != nil {
		return nil, err
	}
	verified := v.verify(s, &r, false) == nil && (!r.Provisioned || r.Helpers == helperID())
	out := object{"id": s.ID(), "name": s.Name(), "status": string(info.Status), "manualStop": r.Manual, "limits": r.Limits, "verified": verified, "provisioned": r.Provisioned, "image": r.Image, "remainingSeconds": 0, "diskBytes": nil, "memoryLimitBytes": nil, "allocatedBytes": nil}
	if storage.AllocatedBytes != nil {
		out["allocatedBytes"] = *storage.AllocatedBytes
	}
	if r.Tools != nil {
		out["tools"] = r.Tools
	}
	op, err := v.p.operation()
	if err != nil {
		return nil, err
	}
	if op != nil {
		out["operation"] = op
	}
	if info.Status == "running" {
		var up int64
		if r.Started > 0 {
			up = time.Now().UnixMilli() - r.Started
		}
		if m, err := s.Metrics(ctx); err == nil {
			up = m.Uptime.Milliseconds()
			out["diskBytes"] = m.UpperUsedBytes
			out["memoryLimitBytes"] = m.MemoryLimitBytes
		}
		out["remainingSeconds"] = max(0, (int64(r.Limits.Lifetime)*1000-up)/1000)
	}
	return out, nil
}

func (v *missionVM) powerOff(s machine, r vmRecord) (string, error) {
	if err := v.identity(s, r); err != nil {
		return "", err
	}
	ctx := context.Background()
	initial, err := s.Info(ctx)
	if err != nil {
		return "", err
	}
	if stopped(initial.Status) {
		return string(initial.Status), nil
	}
	if initial.Status == "paused" {
		if err := s.Resume(ctx); err != nil {
			return "", err
		}
	}
	if err := s.Stop(ctx, msb.WithStopTimeout(10*time.Second)); err != nil {
		if !msb.IsKind(err, msb.ErrSandboxStopTimedOut) {
			return "", err
		}
		current, err := s.Info(ctx)
		if err != nil {
			return "", err
		}
		if stopped(current.Status) {
			return string(current.Status), nil
		}
		if current.ID != initial.ID || current.Status != "draining" && (current.UpdatedAt == nil || initial.UpdatedAt == nil || !current.UpdatedAt.Equal(*initial.UpdatedAt)) {
			return "", errors.New("VM run changed while stopping. Check openswarm vm status.")
		}
		fmt.Fprintln(os.Stderr, "Graceful shutdown timed out. Stopping this VM may lose unsaved in-memory work.")
		if err := s.Kill(ctx, msb.WithKillTimeout(5*time.Second)); err != nil {
			return "", err
		}
	}
	status, err := s.Status(ctx)
	if err != nil || !stopped(status) {
		return "", errors.New("Shutdown unresolved. Check openswarm vm status.")
	}
	return string(status), nil
}

// Offline stop never calls the coordinator or consults the credential helper.
func stopLocal(c *client, f map[string]string) (object, error) {
	unlock, err := reserve(filepath.Join(c.root, "lifecycle"), normalWait)
	if err != nil {
		return nil, err
	}
	defer unlock()
	rows, err := (registry{root: c.root}).all(true)
	if err != nil {
		return nil, err
	}
	candidates := map[string]*project{}
	for _, p := range rows {
		if p.record.API != c.origin || f["mission"] != "" && p.record.Slug != f["mission"] {
			continue
		}
		if f["attempt"] != "" {
			members, err := p.members()
			if err != nil {
				return nil, err
			}
			match := false
			for _, m := range members {
				if exists(m.path(f["attempt"])) {
					match = true
				}
			}
			if !match {
				continue
			}
		}
		candidates[p.record.Name] = p
	}
	missing := errors.New("Specify the registered --mission SLUG to stop")
	if len(candidates) == 0 {
		return nil, missing
	}
	local, err := c.connect(c, false)
	if err != nil {
		return nil, err
	}
	var target *project
	ctx := context.Background()
	if len(candidates) == 1 {
		for _, p := range candidates {
			target = p
		}
	} else {
		page, err := local.List(ctx)
		if err != nil {
			return nil, err
		}
		for _, s := range page {
			p := candidates[s.Name()]
			if p == nil {
				continue
			}
			status, err := s.Status(ctx)
			if err != nil {
				return nil, err
			}
			if stopped(status) {
				continue
			}
			if target != nil {
				return nil, errors.New("Multiple VMs are running. Specify --mission or --attempt.")
			}
			target = p
		}
		if file := filepath.Join(c.root, "last-vm"); target == nil && exists(file) {
			var id string
			if err := readState(file, &id); err != nil {
				return nil, err
			}
			for _, p := range candidates {
				if p.record.ID == id {
					target = p
				}
			}
		}
	}
	if target == nil {
		return nil, missing
	}
	v := newVM(c, target)
	r, err := v.state()
	if err != nil {
		return nil, err
	}
	s, err := local.Get(ctx, target.record.Name)
	if err != nil {
		return nil, err
	}
	if err := v.identity(s, r); err != nil {
		return nil, err
	}
	r.Manual = true
	if err := save(v.file, r); err != nil {
		return nil, err
	}
	status, err := v.powerOff(s, r)
	if err != nil {
		return nil, err
	}
	return object{"id": s.ID(), "name": s.Name(), "status": status, "manualStop": true}, nil
}

type session struct {
	vm        *missionVM
	s         machine
	r         vmRecord
	freshBoot bool
}

func (v *missionVM) open(intent string) (*session, error) {
	if err := v.ready(intent == "join"); err != nil {
		return nil, err
	}
	unlock, err := reserve(filepath.Join(v.p.dir, "boot"), time.Minute)
	if err != nil {
		return nil, err
	}
	defer unlock()
	// Another agent may have switched releases while this command queued.
	if _, _, err := v.api.installation(); err != nil {
		return nil, err
	}
	boot, err := v.launch(intent)
	if err != nil {
		return nil, err
	}
	mode := "verify"
	if !boot.r.Provisioned {
		mode = "install"
	} else if boot.r.Helpers != helperID() {
		// The boot lock keeps new sessions out. Existing sessions hold their
		// own work lock until their final guest command has returned.
		if err := boot.beginHelperUpdate(); err != nil {
			return nil, err
		}
		mode = "update"
	}
	if !boot.r.Prepared {
		if err := boot.prepare(mode); err != nil {
			return nil, err
		}
	}
	return boot, nil
}

func (v *missionVM) launch(intent string) (*session, error) {
	unlock, err := reserve(v.life, time.Minute)
	if err != nil {
		return nil, err
	}
	defer unlock()
	ctx := context.Background()
	if err := v.p.current(); err != nil {
		return nil, err
	}
	var record registration
	if err := readState(filepath.Join(v.p.dir, "registration"), &record); err != nil {
		return nil, err
	}
	if !exists(v.file) {
		if intent != "join" || record.Joined {
			return nil, errors.New("Missing VM registration. Check openswarm workspace.")
		}
		if err := save(v.file, vmRecord{Image: imageName(), Limits: defaults}); err != nil {
			return nil, err
		}
	}
	r, err := v.state()
	if err != nil {
		return nil, err
	}
	if !r.Provisioned && (record.Joined || intent == "wake") {
		return nil, errors.New("Use join to finish provisioning this mission.")
	}
	if r.Manual && intent != "start" {
		return nil, errors.New("The VM was stopped manually. Use openswarm vm start.")
	}
	s, err := v.local.Get(ctx, record.Name)
	boot := false
	if err != nil {
		if !msb.IsKind(err, msb.ErrSandboxNotFound) || r.ID != "" || record.Joined || intent != "join" {
			return nil, err
		}
		if err := checkCapacity(v.local, record.Name); err != nil {
			return nil, err
		}
		if _, err := v.local.capacity(r.Limits.Memory, r.Limits.Disk*1024); err != nil {
			return nil, err
		}
		s, err = v.local.Create(ctx, record.Name, r.Limits, false)
		if err != nil {
			return nil, err
		}
		boot = true
	}
	if err := v.verify(s, &r, true); err != nil {
		if boot {
			_, _ = v.powerOff(s, r)
		}
		return nil, err
	}
	if r.ID == "" {
		r.ID = s.ID()
		if err := save(v.file, r); err != nil {
			return nil, err
		}
	}
	info, err := s.Info(ctx)
	if err != nil {
		return nil, err
	}
	if stopped(info.Status) {
		exhausted := r.Started != 0 && (info.UpdatedAt == nil || info.UpdatedAt.UnixMilli()-r.Started >= int64(r.Limits.Lifetime)*1000-1000)
		if intent != "start" && (info.Status == "crashed" || exhausted) {
			return nil, errors.New("The last VM run ended unexpectedly or reached its lifetime. Inspect status and use openswarm vm start.")
		}
		if err := checkCapacity(v.local, record.Name); err != nil {
			return nil, err
		}
		if _, err := v.local.capacity(r.Limits.Memory, 0); err != nil {
			return nil, err
		}
		r.Prepared = false
		r.Run = ""
		if err := save(v.file, r); err != nil {
			return nil, err
		}
		s, err = v.local.StartDetached(ctx, record.Name)
		if err != nil {
			return nil, err
		}
		if err := v.verify(s, &r, true); err != nil {
			_, _ = v.powerOff(s, r)
			return nil, err
		}
		boot = true
	} else if info.Status != "running" {
		return nil, fmt.Errorf("VM is %s. Wait for a terminal state or stop it.", info.Status)
	}
	owns, err := s.OwnsLifecycle()
	if err != nil {
		return nil, err
	}
	if owns {
		if err := s.Detach(ctx); err != nil {
			return nil, err
		}
	}
	changed := r.Started == 0 || r.Run == "" || boot
	if changed {
		r.Run = newID()
		r.Prepared = false
		run, err := s.Info(ctx)
		if err != nil {
			return nil, err
		}
		r.Started = time.Now().UnixMilli()
		if run.UpdatedAt != nil {
			r.Started = run.UpdatedAt.UnixMilli()
		}
	}
	if r.Manual || changed {
		r.Manual = false
		if err := save(v.file, r); err != nil {
			return nil, err
		}
	}
	last := filepath.Join(v.p.root, "last-vm")
	var previous string
	if readState(last, &previous) != nil || previous != record.ID {
		if err := save(last, record.ID); err != nil {
			return nil, err
		}
	}
	return &session{vm: v, s: s, r: r, freshBoot: boot}, nil
}

func (b *session) beginHelperUpdate() error {
	v := b.vm
	members, err := v.p.members()
	if err != nil {
		return err
	}
	for _, m := range members {
		if m.journal != v.p.journal && !v.allWorkLocked {
			done, err := lock(filepath.Join(m.journal, "work"))
			if err != nil {
				return errors.New("Guest tools need updating. Wait for other agents to finish their VM commands.")
			}
			done()
		}
		op, err := m.operation()
		if err != nil {
			return err
		}
		// After a confirmed restart the old process cannot still be running.
		// Leave its journal intact so the agent can inspect before recovery.
		if op != nil && !b.freshBoot {
			return fmt.Errorf("An outstanding operation may still be running. Check %s vm status and coordinate a VM stop and restart before inspection.", m.location())
		}
	}
	release, err := reserve(v.life, normalWait)
	if err != nil {
		return err
	}
	defer release()
	cur, err := v.current(b.r)
	if err != nil {
		return err
	}
	// A killed updater leaves a retryable disk. No session can use a partial set.
	cur.Prepared = false
	cur.Helpers = ""
	b.r = cur
	return save(v.file, cur)
}

func (b *session) prepare(mode string) error {
	v := b.vm
	_, err := b.r.Limits.capacity(b.s)
	var tools object
	if err == nil {
		tools, err = provision(b.s, mode)
	}
	release, lockErr := reserve(v.life, normalWait)
	if lockErr != nil {
		return lockErr
	}
	defer release()
	cur, curErr := v.current(b.r)
	if err != nil {
		if curErr == nil && mode != "update" {
			_, _ = v.powerOff(b.s, cur)
		}
		return err
	}
	if curErr != nil {
		return curErr
	}
	if err := v.identity(b.s, cur); err != nil {
		return err
	}
	status, err := b.s.Status(context.Background())
	if err != nil || status != "running" {
		return errors.New("VM stopped during setup. Check openswarm vm status.")
	}
	cur.Tools = tools.pick("python", "uv", "git", "lfs", "rg")
	cur.Helpers = helperID()
	cur.Prepared = true
	cur.Provisioned = true
	b.r = cur
	return save(v.file, cur)
}
