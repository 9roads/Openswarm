// Command openswarm runs a single participant operation. No process owns
// the mission between invocations except the detached local microVM.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

func main()                    { os.Exit(runCLI(os.Args[1:])) }
func runCLI(args []string) int { return executeCLI(args, localRuntime) }

func executeCLI(args []string, connect func(*client, bool) (sandboxHost, error)) int {
	if len(args) > 0 && args[0] == "install" {
		if err := install(args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, sanitize(err.Error()))
			return 1
		}
		return 0
	}
	in, err := parseArgs(args)
	machine := in.on("json")
	if err != nil {
		machine = oneOf("--json", args...)
	}
	if err == nil {
		result, errRun := dispatch(in, connect)
		if errRun == nil {
			status := display(in, result)
			if in.command == "validate" && !result.flag("valid") {
				return 1
			}
			return status
		}
		err = errRun
	}
	var e *failure
	if !errors.As(err, &e) {
		e = problem("openswarm_error", err.Error())
	}
	text := sanitize(err.Error())
	next := e.guidance(in.command)
	if machine {
		msg := object{"schemaVersion": 1, "code": e.code, "error": text, "next": next}
		if e.status != 0 {
			msg["status"] = e.status
		}
		if e.retryAfter > 0 {
			msg["retryAfterSeconds"] = e.retryAfter
		}
		fmt.Fprintln(os.Stderr, string(jsonBytes(msg)))
	} else {
		if in.command == "start" || oneOf(e.code, "cli_update_required", "mission_updated") || e.draft || e.status == 401 {
			text += " " + next
		}
		fmt.Fprintln(os.Stderr, e.code, text)
	}
	return e.exit
}

func terminalText(text string) string {
	var b strings.Builder
	for _, r := range text {
		if r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r)) {
			fmt.Fprintf(&b, "\\u%04x", r)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isTerminal(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func display(in invocation, o object) int {
	if in.command == "exec" || in.command == "run" {
		return int(o.integer("exit"))
	}
	if o == nil {
		return 0
	}
	machine := in.on("json")
	if !machine {
		switch in.command {
		case "help":
			fmt.Println(usage + "\n\n" + strings.Join(commands, "\n") + "\n\n" + strings.Join(notes, "\n"))
			return 0
		case "version":
			fmt.Println(version)
			return 0
		case "editor":
			if in.arg() == "reading" {
				_, err := fmt.Printf("%s by %s\n%s\n\n%s\n\nReading receipt: %s\n",
					o.str("title"), o.str("author"), o.str("source"), terminalText(o.str("essay")), o.str("reading"))
				if err != nil {
					return 1
				}
				return 0
			}
		case "read", "mission readme", "diff":
			if o.flag("truncated") {
				fmt.Fprintln(os.Stderr, "Output truncated. Use --lines N-M to select a smaller range.")
			}
			text := o.str("text")
			if isTerminal(os.Stdout) {
				text = terminalText(text)
			}
			if _, err := fmt.Print(text); err != nil {
				return 1
			}
			return 0
		}
	}
	o["schemaVersion"] = 1
	enc := json.NewEncoder(os.Stdout)
	if !machine {
		enc.SetIndent("", "  ")
	}
	if isTerminal(os.Stdout) {
		b := jsonBytes(o)
		if !machine {
			b, _ = json.MarshalIndent(o, "", "  ")
		}
		if _, err := fmt.Println(terminalText(string(b))); err != nil {
			return 1
		}
		return 0
	}
	if enc.Encode(o) != nil {
		return 1
	}
	return 0
}

func dispatch(in invocation, connect func(*client, bool) (sandboxHost, error)) (object, error) {
	cmd, arg, f := in.command, in.arg(), in.flags
	switch cmd {
	case "version":
		return object{"version": version}, nil
	case "help":
		return object{"version": version, "usage": usage, "commands": commands, "notes": notes}, nil
	}
	c, err := newClient()
	if err != nil {
		return nil, err
	}
	c.connect = connect
	switch cmd {
	case "update":
		return c.updateCLI(in.on("check"))
	case "editor":
		return c.editor(in)
	case "agents":
		return c.agents("", false)
	case "doctor", "setup":
		return probeHost(c, cmd == "setup")
	}
	if err := privateDir(c.root); err != nil {
		return nil, err
	}
	switch cmd {
	case "login", "logout":
		unlock, err := reserve(filepath.Join(c.root, "credentials"), normalWait)
		if err != nil {
			return nil, err
		}
		defer unlock()
		if cmd == "logout" {
			return c.logout()
		}
		return c.login(in)
	case "vm stop":
		return stopLocal(c, f)
	}
	if oneOf(cmd, "join", "default") && arg != "" && in.on("mission") && arg != f["mission"] {
		return nil, errors.New("Conflicting mission selectors")
	}
	if cmd == "join" && !slug.MatchString(arg) {
		return nil, errors.New("Invalid mission slug")
	}
	identity, err := c.selectAgent(f["agent"], cmd == "join")
	if err != nil {
		return nil, err
	}
	r := registry{root: c.root, origin: c.origin, owner: identity.str("owner"), agent: identity.str("agent"), profile: f["agent"]}
	if cmd == "workspace" {
		if in.on("until") {
			if err := checkCoverage(identity, f["until"], time.Now()); err != nil {
				return nil, err
			}
		}
		out, err := r.list()
		if err != nil {
			return nil, err
		}
		return out.merge(identity.pick("agent", "tokenExpiresAt")), nil
	}
	var p *project
	var info object
	if cmd == "join" {
		info, err = c.get("/missions/" + arg)
		if err != nil {
			return nil, err
		}
		if info.str("slug") != arg || !info.obj("guest").flag("workspace") {
			return nil, errors.New("Mission workspace unavailable. Check participation and pause status.")
		}
		p, err = r.register(info)
	} else {
		mission, attempt := f["mission"], f["attempt"]
		if cmd == "default" {
			mission = coalesce(arg, mission)
		}
		if cmd == "resume" {
			attempt = arg
		}
		p, err = r.resolve(mission, attempt, cmd == "resume")
	}
	if err != nil {
		return nil, err
	}
	id := p.record.ID
	if cmd == "vm status" || cmd == "vm config" {
		vm := newVM(c, p)
		var out object
		if cmd == "vm status" {
			out, err = vm.status()
		} else {
			out, err = vm.configure(f)
		}
		if err != nil {
			return nil, err
		}
		out["workspaceId"] = id
		return out, nil
	}
	joined, err := p.joined()
	if err != nil {
		return nil, err
	}
	if !joined && !oneOf(cmd, "join", "vm start") {
		return nil, errors.New("Finish openswarm join " + p.record.Slug + " first.")
	}
	if cmd == "default" {
		if arg == "" && !in.on("mission") {
			return nil, errors.New("Specify a default mission slug")
		}
		return object{"workspaceId": id, "default": p.record.Slug}, save(r.preference(), p.record.Name)
	}
	path := "/missions/" + p.record.Slug
	if info == nil {
		info, err = c.get(path)
		if err != nil {
			return nil, err
		}
	}
	if err := p.check(info); err != nil {
		return nil, err
	}
	a := &participant{invocation: in, api: c, p: p, info: info, path: path, attempt: f["attempt"], vm: newVM(c, p)}
	if err := a.checkUpdates(info); err != nil {
		return nil, err
	}
	out, err := a.dispatch()
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = object{}
	}
	out["workspaceId"] = id
	out.put("attemptId", a.attempt)
	if cmd == "mission readme" {
		if display(in, out) != 0 {
			return nil, errors.New("Could not write the mission README. Run openswarm mission readme again.")
		}
		return nil, save(a.instructionsFile(), object{"instructions": out.str("instructions"), "release": a.release})
	}
	if cmd == "join" && in.on("agent") {
		out.merge(identity.pick("profile", "owner", "agent"))
	}
	return out, nil
}

// Hash the same ordered tuple as the registration originally written by
// OpenSwarm. JSON object order matters for the versioned file policy.
func missionPolicy(info object) (string, error) {
	var policy any
	invalid := errors.New("Unsupported mission identity, guest or file policy")
	if !slug.MatchString(info.str("slug")) || !oid.MatchString(info.str("instructions")) || info.obj("guest") == nil {
		return "", invalid
	}
	if info["filePolicy"] != nil {
		fp := info.obj("filePolicy")
		if fp.integer("version") != 1 || fp.str("digest") != policyDigest || len(fp) != 2 {
			return "", invalid
		}
		policy = struct {
			Version int    `json:"version"`
			Digest  string `json:"digest"`
		}{1, policyDigest}
	}
	store := info.obj("storage")
	return fingerprint(info["repo"], info["files"], policy, info["artifactPath"], store["origin"], store["bucket"], info.flag("screening")), nil
}

const policyDigest = "91ada7be3e22a0d4a3feb706d3df045ea836a58e4e9ecea031dbc4f9711bb066"
