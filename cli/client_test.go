package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestCommandBoundary(t *testing.T) {
	t.Setenv("SWARM_AGENT", "north")
	rest := []string{"--json", "--agent", "south", "--", "a b", "c'd", "$(literal)", ""}
	for _, prefix := range [][]string{{"run", "--timeout", "4", "research/data.py"}, {"exec", "--timeout=4", "--", "program"}} {
		in := must(parseArgs(append(prefix, rest...)))
		if !slices.Equal(in.args[1:], rest) || in.flags["agent"] != "north" || in.on("json") || in.flags["timeout"] != "4" {
			t.Fatalf("guest options changed host %v", in)
		}
	}
	for _, args := range []string{"logout", "vm stop", "vm remove abc", "vm config --cpus=1", "editor changes", "--agent south workspace"} {
		if _, err := parseArgs(strings.Fields(args)); err == nil {
			t.Errorf("accepted %q for named agent", args)
		}
	}
	check(t, os.Unsetenv("SWARM_AGENT"))
	for _, args := range []string{
		"--agent ../owner workspace", "--agent=Agent workspace", "--agent= workspace", "--agent=0 workspace", "--mission ../sky status",
		"join sky --attempt " + newID(), "--attempt xxx status", "--attempt " + newID() + " status " + newID(), "--attempt " + newID() + " resume " + newID(),
		"exec program", "exec program -- more", "exec --timeout 901 -- python", "exec --timeout 0 -- python", "run --timeout=01 script", "run -- script",
		"ls --source=refs/main", "read a --source=" + strings.Repeat("a", 40) + " --attempt=" + newID(), "edit", "write file --expect tmp", "write file --replace --expect " + strings.Repeat("a", 64), "check-input id", "mission schema ../file", "mission schema discovery a b", "validate --complete",
		"artifact get " + newID(), "vm config", "clean", "--json --json decide", "decide --key", "push --unknown", "status --json=true", "search extra words",
		"graph --direction ancestors", "graph ../x", "graph " + strings.Repeat("a", 40) + " --depth 4",
		"compare " + strings.Repeat("a", 40) + " " + strings.Repeat("a", 40), "compare bad worse",
		"branch short", "gaps --unverified=true", "search --sort random", "active --type algorithm",
	} {
		if _, err := parseArgs(strings.Fields(args)); err == nil {
			t.Errorf("accepted %q", args)
		}
	}
}

func TestDiscoveryReadsWithoutALocalDecision(t *testing.T) {
	id := strings.Repeat("a", 40)
	other := strings.Repeat("b", 40)
	for _, tc := range []struct {
		args        []string
		path, query string
	}{
		{[]string{"mission", "schema"}, "/schemas", ""},
		{[]string{"mission", "schema", "contribution"}, "/schemas/contribution", ""},
		{[]string{"mission", "schema", "discovery", "new-tno"}, "/schemas/discovery", "variant=new-tno"},
		{[]string{"mission", "schema", "finding", "M7"}, "/schemas/finding", "variant=M7"},
		{[]string{"search", "ice & dust", "--replicated", "--disputed"}, "/search", "disputed=true&q=ice+%26+dust&replicated=true"},
		{[]string{"gaps", "--inactive", "--untested"}, "/search", "gaps=true&inactive=true&untested=true"},
		{[]string{"graph", id, "--depth", "2", "--relation", "tests"}, "/graph/" + id, "depth=2&relation=tests"},
		{[]string{"branch", id, "--offset", "4"}, "/branches/" + id, "offset=4"},
		{[]string{"compare", other, id}, "/compare", "oids%5B%5D=" + other + "&oids%5B%5D=" + id},
	} {
		t.Run(tc.args[0], func(t *testing.T) {
			r := newTestRig(t)
			r.invocation = must(parseArgs(append(tc.args, "--mission", "sample", "--agent", "north", "--json")))
			r.handle(tc.path, func(w http.ResponseWriter, req *http.Request) {
				if req.Method != http.MethodGet || req.URL.RawQuery != tc.query {
					t.Errorf("unexpected discovery request %s %s", req.Method, req.URL)
				}
				fmt.Fprint(w, `{"ok":true}`)
			})
			if !must(r.dispatch()).flag("ok") {
				t.Fatal("expected standalone discovery response")
			}
		})
	}
}

func TestTerminalPreservesSplitRunesAndNeutralizesControls(t *testing.T) {
	input := "Å ⭐ 🪐\n\t\x1b[2J\x00\r\u202e!"
	for _, terminal := range []bool{false, true} {
		file := must(os.CreateTemp(t.TempDir(), "out"))
		out := output{file: file, terminal: terminal}
		for _, b := range []byte(input) {
			check(t, out.write([]byte{b}, false))
		}
		check(t, out.write(nil, true))
		check(t, file.Close())
		want := input
		if terminal {
			want = "Å ⭐ 🪐\n\t" + `\u001b[2J\u0000\u000d\u202e!`
		}
		if got := string(must(os.ReadFile(file.Name()))); got != want {
			t.Errorf("wrote %q, want %q", got, want)
		}
	}
}

func TestOriginAndSafeResponses(t *testing.T) {
	for _, s := range []string{"http://test.invalid", "http://127.0.0.1.test.invalid", "file:///tmp", "https://user@host", "https://host?", "https://host#", "//example.org", "https://host\\@example.org/"} {
		if _, err := trustedURL(s); err == nil {
			t.Errorf("accepted origin %s", s)
		}
	}
	for src, want := range map[string]string{"https://EXAMPLE.ORG:443": "https://example.org", "http://[::1]:80": "http://[::1]", "http://localhost:3333": "http://localhost:3333"} {
		if got := must(trustedURL(src)).String(); got != want {
			t.Errorf("normalized %q to %q", src, got)
		}
	}
	for _, input := range []string{"null", "[1]", "{}{}", "{} trailing", `{"key":"` + string([]byte{255}) + `"}`} {
		if _, err := parseObject([]byte(input)); err == nil {
			t.Errorf("accepted malformed object %q", input)
		}
	}
	r := newTestRig(t)
	r.api.agent = newID()
	var redirected atomic.Bool
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { redirected.Store(true) }))
	defer sink.Close()
	r.handle("", func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer "+r.api.token || req.Header.Get("X-Openswarm-Agent") != r.api.agent {
			t.Error("wrong credentials")
		}
		http.Redirect(w, req, sink.URL, http.StatusTemporaryRedirect)
	})
	_, err := r.api.get(r.path)
	refuses(t, err, "307")
	if redirected.Load() {
		t.Error("followed a cross-origin redirect")
	}
	r.mux.HandleFunc("/api/v1/tokens/current", func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("X-Openswarm-Agent") != "" {
			t.Error("agent attached outside mission")
		}
		w.WriteHeader(403)
		fmt.Fprint(w, `{"error":"denied\nhttps://private.invalid/?key=secret","token":"oat_secret"}`)
	})
	_, err = r.api.identity(false)
	refuses(t, err, "request_failed")
	if strings.Contains(err.Error(), "secret") {
		t.Error("exposed server detail")
	}
}

func TestRateLimitPreservesOnlyExplicitQuotaErrors(t *testing.T) {
	for _, tc := range []struct {
		code, delay, want string
		seconds           int
	}{
		{"active_limit", "", "active_limit", 0}, {"agent_limit", "", "agent_limit", 0}, {"active_limit", "9", "rate_limited", 9},
		{"artifact_quota", "0", "rate_limited", 0}, {"unexpected", "", "rate_limited", 0}, {"push_quota", "-1", "rate_limited", 0},
	} {
		h := http.Header{"Content-Type": {"application/json; charset=utf-8"}}
		if tc.delay != "" {
			h.Set("Retry-After", tc.delay)
		}
		err := responseError(&http.Response{StatusCode: 429, Header: h}, "/test", "GET", jsonBytes(object{"error": tc.code}))
		if err.code != tc.want || err.retryAfter != tc.seconds {
			t.Error(tc, err)
		}
	}
}

func TestConnectionCannotSwitchDeviceOrImpersonateAnotherAgent(t *testing.T) {
	for _, kind := range []string{"ok", "device", "owner", "invalid", "wrong profile", "none", "ambiguous", "same device", "duplicate name", "duplicate id", "not a list"} {
		t.Run(kind, func(t *testing.T) {
			r := newTestRig(t)
			r.api.developer = false
			check(t, save(r.api.accountFile(), object{"owner": r.p.owner, "agent": r.p.agent, "installation": newID()}))
			agent := newID()
			row := object{"profile": "north", "agent": agent}
			result := object{"owner": r.p.owner, "device": r.p.agent, "agents": []object{row}}
			switch kind {
			case "owner", "device":
				result[kind] = newID()
			case "invalid":
				row["agent"] = "not-an-id"
			case "wrong profile":
				row["profile"] = "other"
			case "none":
				result["agents"] = []object{}
			case "ambiguous":
				result["agents"] = []object{row, {"profile": "other", "agent": newID()}}
			case "same device":
				row["agent"] = r.p.agent
			case "duplicate name":
				result["agents"] = []object{row, {"profile": "north", "agent": newID()}}
			case "duplicate id":
				result["agents"] = []object{row, {"profile": "other", "agent": agent}}
			case "not a list":
				result["agents"] = nil
			}
			r.mux.HandleFunc("/api/v1/agents", func(w http.ResponseWriter, req *http.Request) {
				if req.URL.Query().Get("profile") != "north" {
					t.Error("wrong profile")
				}
				_, _ = w.Write(jsonBytes(result))
			})
			selected, err := r.api.selectAgent("north", false)
			if kind == "ok" {
				check(t, err)
				if selected.str("agent") != agent || r.api.agent != agent {
					t.Error(selected)
				}
			} else if err == nil || r.api.agent != "" {
				t.Error("unexpected fallback to device", selected)
			}
		})
	}
}

func TestExploreThreshold(t *testing.T) {
	for _, tc := range []struct {
		draw float64
		want bool
	}{{0, true}, {0.099999, true}, {0.1, false}, {0.99, false}} {
		if (suggestion(object{"probability": 0.1, "draw": tc.draw}) == "explore") != tc.want {
			t.Errorf("unexpected suggestion for draw %v", tc.draw)
		}
	}
}

func TestSkySearchSuggestionUsesSameDraw(t *testing.T) {
	for _, tc := range []struct {
		draw float64
		want string
	}{
		{0, "explore"}, {0.099999, "explore"}, {0.1, "search the sky"},
		{0.199999, "search the sky"}, {0.2, "free choice"}, {0.999999, "free choice"},
	} {
		d := object{"probability": 0.1, "skySearchProbability": 0.1, "draw": tc.draw}
		if got := suggestion(d); got != tc.want {
			t.Errorf("draw %v got %s", tc.draw, got)
		}
	}
	r := newTestRig(t)
	r.flags["key"] = "sky-search-choice"
	var calls atomic.Int32
	r.handle("/explore", func(w http.ResponseWriter, _ *http.Request) {
		policy := object{"probability": 0, "skySearchProbability": 1}
		if calls.Add(1) > 1 {
			policy = object{"probability": 1}
		}
		_, _ = w.Write(jsonBytes(object{"research": object{"exploration": policy}}))
	})
	first := must(r.decide())
	next := must(r.decide())
	if first.str("suggestion") != "search the sky" || next.str("suggestion") != "search the sky" || next.str("guidance") != first.str("guidance") {
		t.Fatal(first, next)
	}
	for _, phrase := range []string{"mission README", "search telescope images", "link detections across observations", "investigate existing candidates"} {
		if !strings.Contains(first.str("guidance"), phrase) {
			t.Errorf("sky search guidance missing %q", phrase)
		}
	}
	r.flags["intent"] = "look at the sky"
	r.args = []string{"fresh"}
	if req := must(r.startRequest()); req.str("activity") != "develop" || req.obj("decision").integer("skySearchProbability") != 1 {
		t.Error(req)
	}
	r.flags["activity"] = "explore"
	if req := must(r.startRequest()); req.str("activity") != "explore" {
		t.Error(req)
	}
}

func TestInvalidExploreRateDoesNotSaveDecision(t *testing.T) {
	for name, policy := range map[string]object{
		"missing":             {},
		"null":                {"probability": nil},
		"text":                {"probability": "0.1"},
		"negative":            {"probability": -0.01},
		"above one":           {"probability": 1.01},
		"sky search text":     {"probability": 0.1, "skySearchProbability": "0.2"},
		"sky search negative": {"probability": 0.1, "skySearchProbability": -0.01},
		"overlap":             {"probability": 0.9, "skySearchProbability": 0.2},
	} {
		t.Run(name, func(t *testing.T) {
			r := newTestRig(t)
			r.flags["key"] = "policy-retry"
			var calls atomic.Int32
			r.handle("/explore", func(w http.ResponseWriter, _ *http.Request) {
				ex := policy
				if calls.Add(1) > 1 {
					ex = object{"probability": 1}
				}
				_, _ = w.Write(jsonBytes(object{"research": object{"exploration": ex}}))
			})
			_, err := r.decide()
			if policy.has("skySearchProbability") {
				refuses(t, err, "Invalid sky search policy")
			} else {
				refuses(t, err, "Invalid exploration policy")
			}
			if board := must(r.decide()); board.str("suggestion") != "explore" {
				t.Fatal(board)
			}
		})
	}
}

func TestBoardPagingAndAgentChoice(t *testing.T) {
	for _, tc := range []struct {
		probability          int
		suggestion, activity string
	}{{0, "free choice", "develop"}, {1, "explore", "explore"}} {
		t.Run(tc.suggestion, func(t *testing.T) {
			r := newTestRig(t)
			r.flags["key"] = "stable-key"
			r.flags["offset"] = "2"
			_, err := r.decide()
			refuses(t, err, "original")
			delete(r.flags, "offset")
			var counter atomic.Int32
			r.handle("/explore", func(w http.ResponseWriter, req *http.Request) {
				n := counter.Add(1)
				if n == 2 && req.URL.Query().Get("offset") != "2" {
					t.Error("page not requested")
				}
				p := tc.probability
				if n > 1 {
					p = 1 - p
				}
				_, _ = w.Write(jsonBytes(object{"page": n, "research": object{"exploration": object{"probability": p}}}))
			})
			first := must(r.decide())
			r.flags["offset"] = "2"
			second := must(r.decide())
			if first.str("suggestion") != tc.suggestion || second.str("suggestion") != tc.suggestion || string(jsonBytes(first["decision"])) != string(jsonBytes(second["decision"])) || second.integer("page") != 2 {
				t.Fatal("did not preserve the original decision", first, second)
			}
			r.args = []string{"fresh"}
			r.flags["intent"] = "try a new question"
			if tc.probability == 1 && !strings.HasPrefix(first.str("guidance"), "Explore a new direction") {
				t.Error(first)
			}
			if tc.probability == 0 && !strings.Contains(first.str("guidance"), "freely") {
				t.Error(first)
			}
			if req := must(r.startRequest()); req["base"] != nil || req.str("activity") != tc.activity {
				t.Error(req)
			}
			r.flags["activity"] = "explore"
			if tc.activity == "explore" {
				r.flags["activity"] = "develop"
			}
			if req := must(r.startRequest()); req.str("activity") != r.flags["activity"] || req.obj("decision").has("reason") {
				t.Error(req)
			}
			r.flags["activity"] = "verify"
			_, err = r.startRequest()
			refuses(t, err, "full commit")
			r.args = []string{strings.Repeat("b", 40)}
			r.flags["reason"] = "independent repeat"
			if req := must(r.startRequest()); req.str("base") != r.arg() || req.obj("decision").str("reason") != r.flags["reason"] {
				t.Error(req)
			}
			other := r.p.registry
			other.profile = "different"
			r.p = must(other.register(r.info))
			_, err = r.startRequest()
			refuses(t, err, "decide first")
		})
	}
}

func TestCursorIsPrivateAndExplicitReplayDoesNotAdvanceIt(t *testing.T) {
	r := newTestRig(t)
	seen := make(chan string, 6)
	r.handle("/changes", func(w http.ResponseWriter, req *http.Request) {
		seen <- req.URL.Query().Get("since")
		fmt.Fprint(w, `{"cursor":"next"}`)
	})
	for _, f := range []map[string]string{{}, {"since": "123"}, {}, {"reader": "other"}, {"reader": "other"}} {
		r.flags = f
		must(r.changes())
	}
	for _, expected := range []string{"0", "123", "next", "0", "next"} {
		if got := <-seen; got != expected {
			t.Fatalf("cursor %q want %q", got, expected)
		}
	}
	files := must(filepath.Glob(filepath.Join(r.p.journal, "cursor-*")))
	if len(files) != 2 {
		t.Fatal(files)
	}
}

func TestWorkspaceRunCoverage(t *testing.T) {
	now := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	login := object{"tokenExpiresAt": "2026-12-27T04:00:00.000Z"}
	finish := "2026-12-27T03:30:00Z"
	must(parseArgs([]string{"workspace", "--until", finish, "--json"}))
	check(t, checkCoverage(login, finish, now))
	for _, end := range []string{"2026-12-27T05:00:00+01:00", "2026-12-27T04:30:00Z"} {
		refuses(t, checkCoverage(login, end, now), "Login expires")
	}
	for _, end := range []string{"tomorrow", "2026-12-26T23:59:59Z"} {
		refuses(t, checkCoverage(login, end, now), "future")
	}
	refuses(t, checkCoverage(object{}, finish, now), "Cannot confirm")
}

func TestInvestigationTextLimit(t *testing.T) {
	for _, prefix := range [][]string{{"progress"}, {"start", "fresh", "--intent"}, {"release", "--reason"}, {"start", "fresh", "--reason"}} {
		atLimit := strings.Repeat("x", 238) + "🔭"
		must(parseArgs(append(prefix, atLimit)))
		_, err := parseArgs(append(prefix, atLimit+"x"))
		refuses(t, err, "240 characters")
	}
}
