package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

func confirm(id, description string) error {
	if !isTerminal(os.Stdin) || !isTerminal(os.Stderr) {
		return errors.New("This change needs participant confirmation at an interactive terminal.")
	}
	phrase := "confirm " + id + " " + newID()[:8]
	fmt.Fprintf(os.Stderr, "%s\nType %s to proceed: ", description, phrase)
	done := make(chan bool, 1)
	go func() {
		line, err := bufio.NewReaderSize(os.Stdin, 256).ReadSlice('\n')
		done <- err == nil && (string(line) == phrase+"\n" || string(line) == phrase+"\r\n")
	}()
	select {
	case ok := <-done:
		if ok {
			return nil
		}
	case <-time.After(time.Minute):
	}
	return errors.New("Cancelled. No changes were made.")
}

func (v *missionVM) configure(f map[string]string) (object, error) {
	if err := v.ready(false); err != nil {
		return nil, err
	}
	release, err := reserve(v.life, normalWait)
	if err != nil {
		return nil, err
	}
	defer func() {
		if release != nil {
			release()
		}
	}()
	ctx := context.Background()
	r, err := v.state()
	if err != nil {
		return nil, err
	}
	s, err := v.local.Get(ctx, v.p.record.Name)
	if err != nil {
		return nil, err
	}
	if err := v.verify(s, &r, true); err != nil {
		return nil, err
	}
	before := r.Limits
	next, err := before.resized(f)
	if err != nil {
		return nil, err
	}
	if next == before {
		return object{"id": s.ID(), "limits": before, "changed": false}, nil
	}
	if st, err := s.Status(ctx); err != nil || st != "stopped" {
		return nil, errors.New("Stop this VM before changing its resources.")
	}
	check := func() error {
		_, err := v.local.capacity(next.Memory, (next.Disk-before.Disk)*1024)
		return err
	}
	if err := check(); err != nil {
		return nil, err
	}
	if next.CPUs > before.CPUs || next.Memory > before.Memory || next.Disk > before.Disk {
		id := s.ID()
		release()
		release = nil
		if err := v.confirm(id, fmt.Sprintf("Increase resources on %s from %s to %s? Disk growth is permanent.", s.Name(), jsonBytes(before), jsonBytes(next))); err != nil {
			return nil, err
		}
		release, err = reserve(v.life, normalWait)
		if err != nil {
			return nil, err
		}
		cur, err := v.state()
		if err != nil {
			return nil, err
		}
		s, err = v.local.Get(ctx, v.p.record.Name)
		if err != nil {
			return nil, err
		}
		if err := v.verify(s, &cur, true); err != nil {
			return nil, err
		}
		st, err := s.Status(ctx)
		if err != nil || s.ID() != id || cur.Run != r.Run || cur.Limits != before || st != "stopped" {
			return nil, errors.New("VM changed during confirmation. Review the current limits and try again.")
		}
		r = cur
		if err := check(); err != nil {
			return nil, err
		}
	}
	request := msb.ModifyOptions{CPUs: uint8(next.CPUs), MaxCPUs: uint8(next.CPUs), MemoryMiB: uint32(next.Memory), MaxMemoryMiB: uint32(next.Memory), Policy: msb.ModificationPolicyNextStart, DryRun: true}
	if next.Disk != before.Disk {
		request.RootDiskSizeMiB = uint32(next.Disk * 1024)
	}
	plan, err := s.Modify(ctx, request)
	if err != nil {
		return nil, err
	}
	invalid := errors.New("Unsupported resize. The mission disk has been preserved.")
	if len(plan.Conflicts) > 0 {
		return nil, invalid
	}
	for _, change := range plan.Changes {
		if change.Disposition == msb.ModificationDispositionUnsupported {
			return nil, invalid
		}
	}
	r.Changes = &next
	if err := save(v.file, r); err != nil {
		return nil, err
	}
	request.DryRun = false
	plan, err = s.Modify(ctx, request)
	if err != nil {
		return nil, err
	}
	if !plan.Applied {
		return nil, errors.New("VM resize was not applied")
	}
	if err := v.verify(s, &r, true); err != nil {
		return nil, err
	}
	if r.Limits != next {
		return nil, errors.New("VM resize could not be verified")
	}
	return object{"id": s.ID(), "before": before, "limits": next, "changed": true}, nil
}

func (v *missionVM) closed() ([]object, error) {
	members, err := v.p.members()
	if err != nil {
		return nil, err
	}
	outstanding := errors.New("Resolve outstanding work and receipts before removing this VM.")
	var all []object
	for _, m := range members {
		if op, err := m.operation(); err != nil || op != nil {
			return nil, outstanding
		}
		states, err := m.attempts()
		if err != nil {
			return nil, err
		}
		for _, s := range states {
			_, ready := s["ready"].(bool)
			if !ready || s["pending"] != nil || s.flag("closing") || !oneOf(s.str("outcome"), "released", "expired", "lease_lost", "completed", "restricted", "suspended") {
				return nil, outstanding
			}
		}
		all = append(all, states...)
	}
	return all, nil
}

func (v *missionVM) remove(id string, inspect func([]object) error) (object, error) {
	if err := v.ready(false); err != nil {
		return nil, err
	}
	r, err := v.state()
	if err != nil {
		return nil, err
	}
	if id == "" || id != r.ID {
		return nil, errors.New("Provide the exact VM ID from openswarm vm status.")
	}
	states, err := v.closed()
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	p := v.p
	name := p.record.Name
	marker := filepath.Join(p.dir, "removal")
	intent := func() object {
		return object{"id": id, "name": name, "workspace": p.record.ID, "run": r.Run, "startedAt": r.Started}
	}
	archive := func() (object, error) {
		return object{"removed": id}, os.Rename(p.dir, filepath.Join(p.root, "removed-"+newID()))
	}
	s, err := v.local.Get(ctx, name)
	if msb.IsKind(err, msb.ErrSandboxNotFound) && exists(marker) {
		// Recover a crash between destruction and archival only for this boot.
		release, err := reserve(v.life, normalWait)
		if err != nil {
			return nil, err
		}
		defer release()
		page, err := v.local.List(ctx)
		if err != nil {
			return nil, err
		}
		invalid := errors.New("Cannot verify the confirmed VM removal. Preserve the registration.")
		cur, err := v.state()
		if err != nil {
			return nil, err
		}
		previous, err := readRecord(marker)
		if err != nil {
			return nil, err
		}
		if r.Run == "" || p.current() != nil || !bytes.Equal(jsonBytes(r), jsonBytes(cur)) || !bytes.Equal(jsonBytes(intent()), jsonBytes(previous)) {
			return nil, invalid
		}
		for _, disk := range page {
			if disk.ID() == id || disk.Name() == name {
				return nil, invalid
			}
		}
		return archive()
	}
	if err != nil {
		return nil, err
	}
	if err := v.identity(s, r); err != nil {
		return nil, err
	}
	status, err := s.Status(ctx)
	if err != nil {
		return nil, err
	}
	if status == "stopped" && !r.Manual {
		b, err := v.open("wake")
		if err != nil {
			return nil, err
		}
		r = b.r
		s = b.s
		if r.ID != id {
			return nil, errors.New("VM identity changed. Check openswarm vm status.")
		}
		status, err = s.Status(ctx)
		if err != nil {
			return nil, err
		}
	}
	if status != "running" {
		return nil, errors.New("Use openswarm vm start to inspect drafts before removal.")
	}
	if err := inspect(states); err != nil {
		return nil, err
	}
	if err := v.confirm(id, "Permanently remove "+name+" for "+p.record.Slug+"? All agents will lose their drafts, scratch data, caches, squash backups and guest Git history."); err != nil {
		return nil, err
	}
	if err := inspect(states); err != nil {
		return nil, err
	}
	release, err := reserve(v.life, normalWait)
	if err != nil {
		return nil, err
	}
	defer release()
	cur, err := v.current(r)
	if err != nil {
		return nil, err
	}
	if _, err := v.closed(); err != nil {
		return nil, err
	}
	target, err := v.local.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	if _, err = v.powerOff(target, cur); err != nil {
		return nil, err
	}
	if err := v.identity(target, cur); err != nil {
		return nil, err
	}
	if err := save(marker, intent()); err != nil {
		return nil, err
	}
	if err := target.Destroy(ctx, msb.WithDestroyTimeout(10*time.Second)); err != nil {
		return nil, err
	}
	return archive()
}
