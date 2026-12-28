package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func (r *testRig) pending(t *testing.T, screening bool) *publication {
	t.Helper()
	r.info["screening"] = screening
	s := testAttempt(t, r.p)
	s["outcome"] = "active"
	r.attempt = s.str("id")
	req := object{"attempt": r.attempt, "generation": 1, "base": nil, "tip": strings.Repeat("b", 40), "key": newID(), "complete": false}
	s["pending"] = req
	pub := must(r.publication(r.p, s))
	check(t, pub.save())
	return pub
}

func (p *publication) saved() object { return must(p.workspace.state(p.state.str("id"))) }

func TestPendingPublicationPinsTheOriginalRequest(t *testing.T) {
	r := newTestRig(t)
	p := r.pending(t, false)
	for k, v := range (object{"generation": 2, "attempt": newID(), "base": strings.Repeat("c", 40), "tip": "main", "id": "bad", "transfer": "bad"}) {
		s := p.saved()
		s.obj("pending")[k] = v
		_, err := r.publication(r.p, s)
		refuses(t, err, "does not match")
	}
}

func TestStatusRecoversLostGrantWithoutGuestOrTicketInJournal(t *testing.T) {
	r := newTestRig(t)
	p := r.pending(t, false)
	req := p.state.obj("pending")
	req["requesting"] = true
	req["complete"] = true
	req["hypothesis"] = "fast mover"
	check(t, p.save())
	id := newID()
	tip := req.str("tip")
	r.handle("/pushes", func(w http.ResponseWriter, q *http.Request) {
		data := must(bounded(q.Body, 4096))
		if q.Method != "POST" || string(data) != string(jsonBytes(req.pick("generation", "attempt", "base", "tip", "key", "complete"))) {
			t.Error("changed request", string(data))
		}
		_, _ = w.Write(jsonBytes(object{"id": id, "oid": tip, "ticket": "secret-ticket", "ref": "refs/private"}))
	})
	r.reply("/pushes/"+id+"/confirm", 200, object{"id": id, "oid": tip, "state": "published", "completion": "completed", "ticket": "secret-ticket"})
	result := must(r.status())
	s := p.saved()
	if result.str("state") != "published" || s.has("pending") || s.str("outcome") != "completed" || s.str("base") != tip || s.str("branch") != tip || s.str("hypothesis") != "fast mover" {
		t.Fatal(result, s)
	}
	if exists(r.vm.file) || strings.Contains(string(jsonBytes(s)), "secret-ticket") || strings.Contains(string(jsonBytes(result)), "secret-ticket") {
		t.Fatal("status accessed guest or leaked ticket")
	}
}

func TestReceiptIdentityAndConflict(t *testing.T) {
	for _, change := range []string{"id", "oid", "held", "rejected", "unattributed"} {
		t.Run(change, func(t *testing.T) {
			r := newTestRig(t)
			p := r.pending(t, false)
			id := newID()
			req := p.state.obj("pending")
			req["id"] = id
			check(t, p.save())
			receipt := object{"id": id, "oid": req["tip"], "state": change, "error": "not_admitted", "retry": "review", "private": "should not appear"}
			code := 409
			if change == "id" || change == "oid" {
				code = 200
				receipt["state"] = "published"
				receipt[change] = newID()
			}
			r.reply("/pushes/"+id+"/confirm", code, receipt)
			out, err := r.status()
			if code == 409 {
				check(t, err)
				if out.str("state") != change || out.has("private") || out.str("retry") != "review" {
					t.Fatal(out)
				}
			} else {
				refuses(t, err, "identity changed")
			}
			if p.saved().has("pending") != (change != "rejected") {
				t.Fatal("unexpected pending state")
			}
		})
	}
}

func TestOnlyDefinitivePreGrantRefusalsUnlockTheDraft(t *testing.T) {
	for _, tc := range []struct {
		status      int
		code, phase string
		unlock      bool
	}{
		{422, "invalid_test", "request", true}, {409, "lease_lost", "request", true},
		{422, "key_reused", "request", false}, {404, "unknown_mission", "request", false}, {400, "request_failed", "request", false},
		{413, "slice_limit", "reserved", true}, {413, "record_limit", "reserved", true}, {429, "artifact_quota", "reserved", true},
		{413, "record_limit", "allocated", false}, {429, "rate_limited", "reserved", false}, {409, "reserved", "allocated", false},
		{500, "unexpected", "request", false}, {401, "unauthorized", "request", false}, {422, "manifest_mismatch", "reserved", false},
		{422, "invalid_test", "granted", false}, {409, "lease_lost", "granted", false},
	} {
		t.Run(tc.code+"-"+tc.phase, func(t *testing.T) {
			r := newTestRig(t)
			p := r.pending(t, false)
			req := p.state.obj("pending")
			switch tc.phase {
			case "reserved":
				req["reservation"] = object{}
			case "allocated":
				req["transfer"] = newID()
			case "request":
				req["requesting"] = true
			case "granted":
				req["id"] = newID()
			}
			check(t, p.save())
			refusal := requestFailure(tc.status, tc.code)
			if p.refused(refusal) != refusal {
				t.Fatal("refusal changed")
			}
			if p.saved().has("pending") == tc.unlock {
				t.Fatal("wrong draft lock state")
			}
			if files := must(filepath.Glob(p.file + ".refused-*")); (len(files) == 1) != tc.unlock {
				t.Fatal("refusal journal mismatch", files)
			}
		})
	}
}

func TestConfirmedAdmissionFailureCanBeCorrected(t *testing.T) {
	r := newTestRig(t)
	p := r.pending(t, false)
	id := newID()
	req := p.state.obj("pending")
	req.merge(object{"id": id, "refusal": "invalid_test"})
	check(t, p.save())
	r.reply("/pushes/"+id+"/confirm", 200, object{"id": id, "oid": req["tip"], "state": "requested", "retry": "push_same_tip"})
	result := must(r.status())
	if result.str("retry") != "correct_draft" || result.str("next") == "" || p.saved().has("pending") || p.saved()["base"] != nil {
		t.Error(result)
	}
}

func TestSettlementRacesWithPublication(t *testing.T) {
	for _, screen := range []bool{false, true} {
		for _, ending := range []string{"closed", "published", "unknown", "ongoing", "wrong generation", "held"} {
			prefix := "direct"
			if screen {
				prefix = "screening"
			}
			t.Run(prefix+"-"+ending, func(t *testing.T) {
				r := newTestRig(t)
				p := r.pending(t, screen)
				req := p.state.obj("pending")
				id := newID()
				req["requesting"] = true
				path := "/pushes/" + id
				if screen {
					req["transfer"] = id
					r.reply("/transfers/"+id, 200, object{"id": id, "state": "ready"})
				} else {
					req["id"] = id
					path += "/confirm"
				}
				check(t, p.save())
				var queries atomic.Int32
				r.handle(path, func(w http.ResponseWriter, q *http.Request) {
					if (q.Method == "GET") != screen {
						t.Error("unexpected receipt method")
					}
					n := queries.Add(1)
					receipt := object{"id": id, "oid": req["tip"]}
					if n == 2 && ending == "published" {
						receipt["state"] = "published"
					} else if n == 2 && ending == "unknown" {
						w.WriteHeader(503)
						receipt = object{"error": "unavailable"}
					} else if n == 2 && ending == "held" {
						receipt["state"] = "held"
						receipt["retry"] = "review"
					} else if screen {
						w.WriteHeader(404)
						receipt = object{"error": "unknown_push"}
					} else {
						receipt["state"] = "requested"
						receipt["retry"] = "push_same_tip"
					}
					_, _ = w.Write(jsonBytes(receipt))
				})
				settle := object{"id": r.attempt, "generation": 1, "settled": ending != "ongoing"}
				if ending == "wrong generation" {
					settle["generation"] = 2
				}
				r.reply("/attempts/"+r.attempt+"/settlement", 200, settle)
				out, err := r.status()
				switch ending {
				case "unknown":
					refuses(t, err, "503")
				case "wrong generation":
					refuses(t, err, "settlement")
				case "closed":
					check(t, err)
					if out.str("outcome") != "lease_lost" {
						t.Fatal(out)
					}
				case "published":
					check(t, err)
					if p.saved().str("base") != req["tip"] {
						t.Fatal("missed the late receipt")
					}
				default:
					check(t, err)
				}
				if p.saved().has("pending") == oneOf(ending, "published", "closed") {
					t.Error("wrong settlement result", out)
				}
				expected := int32(2)
				if oneOf(ending, "wrong generation", "ongoing") {
					expected = 1
				}
				if queries.Load() != expected {
					t.Errorf("%d receipt checks, expected %d", queries.Load(), expected)
				}
			})
		}
	}
}

func TestScreeningRollsBackOnlyTheLatestRejectedParent(t *testing.T) {
	for _, scenario := range []string{"rejected", "resubmitted", "queued child"} {
		t.Run(scenario, func(t *testing.T) {
			r := newTestRig(t)
			p := r.pending(t, true)
			req := p.state.obj("pending")
			req["transfer"] = newID()
			req["hypothesis"] = "explanation"
			result := object{"id": req["transfer"], "oid": req["tip"], "state": "pending", "base": nil}
			must(p.accept(result, nil))
			child := object{"attempt": r.attempt, "generation": 1, "tip": strings.Repeat("c", 40), "base": req["tip"], "transfer": newID(), "key": newID()}
			p.state["pending"] = child
			check(t, p.save())
			result["state"] = "rejected"
			rows := []object{result}
			switch scenario {
			case "resubmitted":
				rows = append(rows, object{"id": newID(), "oid": req["tip"], "state": "pending", "base": nil})
			case "queued child":
				rows = append(rows, object{"id": child["transfer"], "oid": child["tip"], "state": "waiting", "base": req["tip"]})
			}
			r.reply("/pushes", 200, object{"submissions": rows, "outcome": "active"})
			_, err := p.history()
			if scenario == "queued child" {
				refuses(t, err, "screening changed")
			} else {
				check(t, err)
			}
			state := p.saved()
			if scenario == "rejected" {
				if state["base"] != nil || state.has("pending") || state["hypothesis"] != nil {
					t.Error(state)
				}
			} else if state["base"] != req["tip"] || state.obj("pending").str("transfer") != child["transfer"] {
				t.Error(state)
			}
		})
	}
}

func TestLeaseLookupAndLateHeartbeat(t *testing.T) {
	for _, status := range []int{409, 503, 200} {
		r := newTestRig(t)
		p := r.pending(t, false)
		path := "/attempts/" + r.attempt
		if status != 200 {
			r.reply(path+"/resume", status, object{"error": "lease_lost"})
			out, err := r.status()
			if status == 409 {
				check(t, err)
				if out.str("outcome") != "lease_lost" || p.saved().has("pending") {
					t.Fatal(out)
				}
			} else {
				refuses(t, err, "503")
				if !p.saved().has("pending") {
					t.Fatal("retired ambiguous request")
				}
			}
			continue
		}
		r.command = "heartbeat"
		// Deliver the renewal after a publication changed the underlying attempt.
		previous := p.saved()
		r.handle(path+"/renew", func(w http.ResponseWriter, _ *http.Request) {
			delete(p.state, "pending")
			p.state["outcome"] = "completed"
			p.state["base"] = strings.Repeat("e", 40)
			if err := p.save(); err != nil {
				t.Error(err)
			}
			_, _ = w.Write(jsonBytes(object{"id": r.attempt, "progress": "scanned", "outcome": "active", "expiresAt": "later"}))
		})
		must(r.update(previous))
		state := p.saved()
		if state.has("pending") || state.str("outcome") != "completed" || state.str("progress") != "scanned" || state.str("base") == "" {
			t.Error(state)
		}
	}
}

func TestUnknownGuestOutcomeSurvivesOnlyUntilAcknowledged(t *testing.T) {
	r := newTestRig(t)
	r.join(t)
	s := testAttempt(t, r.p)
	r.attempt = s.str("id")
	for _, result := range []error{nil, rejected("permission denied"), unknown("")} {
		_, err := r.record("run", func() (object, error) { return object{"exit": 17}, result })
		if !errors.Is(err, result) {
			t.Fatal(err)
		}
		op := must(r.p.operation())
		if (op != nil) != isUnknown(result) {
			t.Fatal("unexpected journal", op)
		}
	}
	op := must(r.p.operation())
	r.command = "exec"
	_, err := r.dispatch()
	if !isUnknown(err) {
		t.Fatal(err)
	}
	r.args = []string{newID()}
	_, err = r.recover()
	refuses(t, err, "exact unresolved")
	r.args = []string{op.str("id")}
	_, err = r.recover()
	refuses(t, err, "vm stop")
	must(stopLocal(r.api, nil))
	r.p.agent = newID()
	result := must(r.recover())
	if result.flag("replayed") || exists(filepath.Join(r.p.journal, "operation")) {
		t.Fatal(result)
	}
	_, err = r.p.choose(r.attempt)
	refuses(t, err, "another device")
}

func TestAgentWorkLocksAndSharedRemoval(t *testing.T) {
	r := newTestRig(t)
	other := r.p.registry
	other.agent = newID()
	other.profile = "member"
	member := must(other.register(r.info))
	s := testAttempt(t, member)
	op := filepath.Join(member.journal, "operation")
	r.command = "vm remove"
	blocked := func() error { var l locks; defer func() { l.release() }(); return r.reserveWork(&l) }
	for _, file := range []string{filepath.Join(member.journal, "work"), member.path(s.str("id")) + ".update", member.path(s.str("id")) + ".publication"} {
		unlock := must(lock(file))
		if !errors.Is(blocked(), busy) {
			t.Fatal("removal ignored an active agent")
		}
		unlock()
	}
	check(t, save(op, object{"id": newID(), "target": s["id"]}))
	if !isUnknown(blocked()) {
		t.Fatal("unacknowledged operation did not block removal")
	}
	check(t, os.Remove(op))
	check(t, blocked())
	_, err := r.vm.closed()
	refuses(t, err, "outstanding")
	s["outcome"] = "released"
	check(t, save(member.path(s.str("id")), s))
	if len(must(r.vm.closed())) != 1 {
		t.Fatal("member missing")
	}
}

func TestWakeRechecksGuestPermissionAndLease(t *testing.T) {
	for _, change := range []string{"paused", "exec disabled", "workspace moved", "instructions", "generation", "base", "closed", "stable"} {
		t.Run(change, func(t *testing.T) {
			r := newTestRig(t)
			r.command = "exec"
			check(t, save(r.instructionsFile(), r.info.pick("instructions")))
			s := testAttempt(t, r.p).merge(object{"outcome": "active"})
			next := exampleMission(r.api.origin, "sample")
			live := object{}.merge(s)
			want := "Attempt lease changed"
			switch change {
			case "paused":
				next.obj("guest")["workspace"] = false
				want = "unavailable"
			case "exec disabled":
				next.obj("guest")["exec"] = false
				want = "unavailable"
			case "instructions":
				next["instructions"] = strings.Repeat("b", 40)
				want = "instructions"
			case "workspace moved":
				next["url"] = r.api.origin + "/another.git"
				want = "workspace changed"
			case "generation":
				live["generation"] = 2
			case "base":
				live["base"] = strings.Repeat("b", 40)
			case "closed":
				live["outcome"] = "completed"
			}
			var calls atomic.Int32
			r.reply("", 200, next)
			r.handle("/attempts/"+s.str("id")+"/resume", func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if calls.Add(1) == 1 {
					_, _ = w.Write(jsonBytes(s))
					return
				}
				_, _ = w.Write(jsonBytes(live))
			})
			check(t, r.authorize(s, false))
			err := r.authorize(s, true)
			if change == "stable" {
				check(t, err)
			} else {
				refuses(t, err, want)
			}
			if (calls.Load() == 1) != (oneOf(want, "unavailable", "workspace changed", "instructions")) {
				t.Fatal("expected permission to be checked before renewing the lease", calls.Load())
			}
		})
	}
}

func TestConcurrentAgentInspectionsWaitForTheWorkLock(t *testing.T) {
	r := newTestRig(t)
	r.command = "read"
	var first locks
	check(t, r.reserveWork(&first))
	waiting := make(chan error, 1)
	go func() {
		var next locks
		defer func() { next.release() }()
		waiting <- r.reserveWork(&next)
	}()
	select {
	case err := <-waiting:
		first.release()
		t.Fatalf("inspection returned before the previous operation ended: %v", err)
	case <-time.After(150 * time.Millisecond):
		first.release()
	}
	check(t, <-waiting)
}

func assertImmediatelyBusy(t *testing.T, r *participant) {
	t.Helper()
	done := make(chan error, 1)
	go func() {
		var held locks
		defer func() { held.release() }()
		done <- r.reserveWork(&held)
	}()
	select {
	case err := <-done:
		if !errors.Is(err, busy) {
			t.Fatalf("%s should fail immediately on contention, got %v", r.command, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("%s queued behind the previous checkout", r.command)
	}
}

func TestImplicitMutationCannotQueueBehindStart(t *testing.T) {
	r := newTestRig(t)
	r.command = "start"
	r.flags["key"] = newID()
	var first locks
	defer func() { first.release() }()
	check(t, r.reserveWork(&first))
	for _, command := range []string{"release", "exec", "push", "write"} {
		r.command = command
		r.attempt = ""
		assertImmediatelyBusy(t, r.participant)
	}
}

func TestDuplicateStartDoesNotQueue(t *testing.T) {
	r := newTestRig(t)
	r.command = "start"
	r.flags["key"] = newID()
	var first locks
	defer func() { first.release() }()
	check(t, r.reserveWork(&first))
	assertImmediatelyBusy(t, r.participant)
}
