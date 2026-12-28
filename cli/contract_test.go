package main

// Only go test -c builds this entry point. The released command has neither
// a fixture backend selector nor a fault injection flag.
import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestMain(m *testing.M) {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "--lifecycle":
			lifecycle()
			return
		case "--contract":
			os.Exit(contract())
		case "--device-contract":
			os.Exit(deviceContract())
		}
	}
	os.Exit(m.Run())
}

func contract() int {
	home, origin, point := os.Getenv("HOME"), os.Getenv("SWARM_API"), os.Getenv("POINT")
	root := filepath.Dir(home)
	cwd, _ := os.Getwd()
	tmp, _ := filepath.EvalSymlinks("/tmp")
	mode, helpers := os.Args[2], os.Args[3]
	// The browser contract uses a fake credential helper in its private
	// home. Pilot contracts supply tokens for the disposable server instead.
	device := mode == "fixture" && filepath.Base(home) == "device" && point == "" &&
		strings.HasPrefix(filepath.Base(root), "swarm-proof-") &&
		os.Getenv("SWARM_TOKEN") == "" && exists(filepath.Join(home, "credential")) &&
		strings.HasPrefix(os.Getenv("PATH"), filepath.Join(root, "bin")+":")
	if !regexp.MustCompile(`^http://127\.0\.0\.1:[0-9]+$`).MatchString(origin) || cwd != home || filepath.Dir(root) != tmp ||
		!regexp.MustCompile(`^[a-z]+$`).MatchString(filepath.Base(home)) || !device && !strings.HasPrefix(os.Getenv("SWARM_TOKEN"), "oat_") ||
		!regexp.MustCompile(`^[a-z-]*$`).MatchString(point) || !oneOf(mode, "native", "fixture") {
		panic("Disposable loopback contract required")
	}
	connect := localRuntime
	if mode == "fixture" {
		if !regexp.MustCompile(`^swarm-(proof|research)-[a-zA-Z0-9]{6}$`).MatchString(filepath.Base(root)) || !filepath.IsAbs(helpers) {
			panic("Unexpected fixture directory")
		}
		for _, name := range helperNames {
			if err := verifyFile(filepath.Join(helpers, name), digest(helperBytes(name)), MiB); err != nil {
				panic(err)
			}
		}
		connect = func(c *client, install bool) (sandboxHost, error) {
			if err := privateDir(vmHome(c)); err != nil {
				return nil, err
			}
			return &fixtureHost{vmHome(c), helpers, point}, nil
		}
	} else if !regexp.MustCompile(`^os-[a-zA-Z0-9]{6}$`).MatchString(filepath.Base(root)) {
		panic("Unexpected native test directory")
	}
	args := os.Args[4:]
	env := append(os.Environ(), "POINT=")
	stop := func() {
		if err := os.WriteFile(filepath.Join(home, point), []byte("ok"), 0600); err != nil {
			panic(err)
		}
		_ = syscall.Kill(os.Getpid(), syscall.SIGKILL)
	}
	granted, received := false, false
	transport := directHTTP.Transport
	observe := roundTrip(func(req *http.Request) (*http.Response, error) {
		path, method := req.URL.Path, req.Method
		api := req.URL.Scheme+"://"+req.URL.Host == origin && strings.HasPrefix(path, "/api/v1/")
		post := func(suffix string) bool { return method == "POST" && strings.HasSuffix(path, suffix) }
		if api && point == "uploaded" && method == "PATCH" || api && oneOf(point, "admitted", "durable") && granted && received && post("/confirm") || point == "chunk" && method == "PUT" && strings.HasPrefix(req.Header.Get("Content-Range"), "bytes 8388608-") {
			stop()
		}
		res, err := transport.RoundTrip(req)
		if err != nil {
			return nil, err
		}
		if point == "" {
			return res, nil
		}
		if api && point == "refused" && post("/transfers") && res.StatusCode == 422 {
			stop()
		}
		if post("/git-receive-pack") {
			received = true
		}
		if res.StatusCode/100 != 2 {
			return res, nil
		}
		if point == "joining" && post("/git-upload-pack") || !api && point == "partial" && method == "PUT" {
			stop()
		}
		if !api {
			return res, nil
		}
		if post("/pushes") {
			granted = true
			if point == "screened" && res.StatusCode == 202 || point == "grant" {
				stop()
			}
		}
		if point == "artifact-reserved" && post("/artifacts") || point == "artifact-complete" && post("/complete") || point == "reserved" && post("/transfers") || point == "verified" && method == "PATCH" {
			stop()
		}
		if post("/attempts") {
			switch point {
			case "started":
				b, _ := bounded(res.Body, MiB)
				v, _ := parseObject(b)
				if !uuid.MatchString(v.str("id")) {
					panic("No attempt ID")
				}
				if err := os.WriteFile(filepath.Join(home, "started-id"), []byte(v.str("id")), 0600); err != nil {
					panic(err)
				}
				stop()
			case "overlap":
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				cmd := exec.CommandContext(ctx, os.Args[0], os.Args[1:]...)
				cmd.Env = env
				out, err := cmd.CombinedOutput()
				if err == nil || !regexp.MustCompile(`checkout in progress|busy|locked`).Match(out) {
					panic("Expected concurrent checkout to be blocked")
				}
				if err := os.WriteFile(filepath.Join(home, point), []byte("blocked"), 0600); err != nil {
					panic(err)
				}
			}
		}
		return res, nil
	})
	directHTTP.Transport, storageHTTP.Transport = observe, observe
	return executeCLI(args, connect)
}

// No network or real credential store is used by the Japa device fixtures.
func deviceContract() int {
	home, cwd := os.Getenv("HOME"), ""
	cwd, _ = os.Getwd()
	if home != cwd || !strings.HasPrefix(filepath.Base(home), "device-credentials-") || os.Getenv("PATH") != home {
		panic("Private device fixture required")
	}
	loginPoll = 0
	polls := 0
	directHTTP.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		fault, path := os.Getenv("FAULT"), r.URL.Path
		if expected := os.Getenv("EXPECT_API"); expected != "" && expected != r.URL.Scheme+"://"+r.URL.Host {
			return nil, errors.New("Wrong origin")
		}
		if !oneOf(r.URL.Hostname(), "first.example.test", "second.example.test") {
			return nil, errors.New("Unexpected test origin")
		}
		grant := filepath.Join(home, r.URL.Hostname()+".grant")
		reply := func(status int, body any, wait ...int) (*http.Response, error) {
			b, ok := body.(string)
			if !ok {
				b = string(jsonBytes(body))
			}
			h := http.Header{"Content-Type": {"application/json"}}
			if len(wait) > 0 {
				h.Set("Retry-After", strconv.Itoa(wait[0]))
			}
			return &http.Response{StatusCode: status, Header: h, Body: io.NopCloser(strings.NewReader(b))}, nil
		}
		if fault == "quota" {
			return reply(429, object{"error": "artifact_quota"})
		}
		if fault == "throttle" {
			return reply(429, object{"error": "artifact_quota"}, 4)
		}
		if r.Method == "POST" && path == "/api/v1/devices" {
			b, _ := io.ReadAll(r.Body)
			v, _ := parseObject(b)
			return reply(200, object{"path": "/authorize/" + v.str("challenge")})
		}
		if r.Method == "POST" && path == "/api/v1/tokens" {
			polls++
			if polls == 1 {
				return reply(202, object{"state": "waiting"})
			}
			if polls == 2 && fault == "limit" {
				return reply(429, "private response", 37)
			}
			if polls > 2 || fault == "expired" {
				return reply(410, object{"error": "device_expired"})
			}
			token := "oat_" + newID()
			if err := save(grant, object{"token": token, "identity": object{"owner": newID(), "agent": newID()}}); err != nil {
				return nil, err
			}
			switch fault {
			case "lost":
				return nil, fmt.Errorf("Connection lost %s", token)
			case "truncated":
				return reply(200, "{\"token\":\""+token)
			case "malformed":
				return reply(200, object{})
			case "gateway":
				return reply(502, "")
			}
			return reply(200, object{"token": token})
		}
		active, err := readRecord(grant)
		if err != nil || r.Header.Get("Authorization") != "Bearer "+active.str("token") {
			return reply(401, object{"error": "unauthorized"})
		}
		if path == "/api/v1/agents" && r.Method == "POST" && fault == "agent_limit" {
			return reply(429, object{"error": "agent_limit"})
		}
		if path != "/api/v1/tokens/current" {
			return nil, errors.New("Unexpected request")
		}
		if r.Method == "DELETE" {
			if fault == "forbidden" {
				return reply(403, object{"error": "forbidden"})
			}
			if err := os.Remove(grant); err != nil {
				return nil, err
			}
			return reply(200, object{"revoked": true})
		}
		if fault == "suspended" {
			return reply(403, object{"error": "revoked_agent"})
		}
		return reply(200, active["identity"])
	})
	return runCLI(os.Args[2:])
}
