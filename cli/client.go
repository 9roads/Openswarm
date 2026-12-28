package main

import (
	"bytes"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// This client never gives a redirect, proxy or cookie jar access to a grant.
var directHTTP = &http.Client{
	Timeout:       time.Minute,
	Transport:     &http.Transport{ForceAttemptHTTP2: true, MaxResponseHeaderBytes: 64 << 10},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type client struct {
	connect                          func(*client, bool) (sandboxHost, error)
	home, root, origin, token, agent string
	developer                        bool
}

func trustedURL(input string) (*url.URL, error) {
	u, err := url.Parse(input)
	if err != nil || u.Hostname() == "" || u.Opaque != "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || strings.ContainsAny(input, "#\\") ||
		(u.Scheme != "https" && !(u.Scheme == "http" && oneOf(strings.ToLower(u.Hostname()), "127.0.0.1", "localhost", "::1"))) {
		return nil, errors.New("Use an HTTPS origin or a loopback development URL")
	}
	u.Host = strings.ToLower(u.Host)
	if u.Scheme == "https" && u.Port() == "443" || u.Scheme == "http" && u.Port() == "80" {
		u.Host = strings.TrimSuffix(u.Host, ":"+u.Port())
	}
	return u, nil
}

func newClient() (c *client, err error) {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil, errors.New("Expected an absolute home directory")
	}
	home, err = filepath.EvalSymlinks(home)
	if err != nil {
		return nil, err
	}
	c = &client{connect: localRuntime, home: home, root: filepath.Join(home, ".local", "state", "openswarm"), token: os.Getenv("SWARM_TOKEN")}
	c.developer = c.token != ""
	source, ok := os.LookupEnv("SWARM_API")
	if !ok {
		source = "http://127.0.0.1:3333"
		if file := filepath.Join(c.root, "origin"); !c.developer && exists(file) {
			if err := privateDir(c.root); err != nil {
				return nil, err
			}
			if err := readState(file, &source); err != nil {
				return nil, err
			}
		}
	}
	u, err := trustedURL(source)
	if err != nil {
		return nil, err
	}
	if !oneOf(u.EscapedPath(), "", "/") {
		return nil, errors.New("SWARM_API must be an origin with no path")
	}
	c.origin = u.Scheme + "://" + u.Host
	return c, nil
}

var errorCode = regexp.MustCompile(`^[a-zA-Z0-9_,. -]{1,160}$`)

func responseError(res *http.Response, path, method string, b []byte) *failure {
	body, _ := parseObject(b)
	code := body.str("error")
	if res.StatusCode == 429 {
		retry := res.Header.Get("Retry-After")
		if res.Header.Values("Retry-After") == nil && len(b) <= 4096 && strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") && oneOf(code, "active_limit", "agent_limit", "pending_limit", "artifact_quota", "push_quota") {
			return requestFailure(429, code)
		}
		e := requestFailure(429, "rate_limited")
		if sec, err := positive(retry, 99999); err == nil {
			e.retryAfter = sec
			e.message += ". Wait at least " + retry + " seconds before checking status."
		} else {
			e.message += ". Wait for the rate limit to reset before checking status."
		}
		return e
	}
	if code == "" {
		fields := []string{}
		for _, v := range body.list("errors") {
			fields = append(fields, asObject(v).str("field"))
		}
		code = strings.Join(fields, ", ")
	}
	if !errorCode.MatchString(code) {
		code = "request_failed"
	}
	e := requestFailure(res.StatusCode, code)
	id := body.str("id")
	if res.StatusCode == 409 && method == "POST" && uuid.MatchString(id) && strings.HasSuffix(path, "/pushes/"+id+"/confirm") && oid.MatchString(body.str("oid")) && oneOf(body.str("state"), "held", "rejected", "unattributed") {
		e.receipt = body.pick("id", "oid", "state")
		if code != "request_failed" {
			e.receipt["error"] = code
		}
		if body.str("retry") == "review" {
			e.receipt["retry"] = "review"
		}
	}
	return e
}

func validToken(s string) bool {
	return len(s) > 0 && len(s) <= 4096 && strings.IndexFunc(s, func(r rune) bool { return r < 33 || r > 126 }) < 0
}

func (c *client) request(method, path string, body object, anonymous bool) (object, error) {
	if !strings.HasPrefix(path, "/") || strings.ContainsAny(path, "#\r\n") || strings.Contains(path, "/../") {
		return nil, errors.New("Unexpected API destination")
	}
	var payload []byte
	if body != nil {
		payload = jsonBytes(body)
	}
	req, err := http.NewRequest(method, c.origin+"/api/v1"+path, bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("Unexpected API destination")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	if !anonymous {
		if c.token == "" {
			if err := c.loadCredential(); err != nil {
				return nil, err
			}
		}
		if !validToken(c.token) {
			return nil, errors.New("Run openswarm login first")
		}
		req.Header.Set("Authorization", "Bearer "+c.token)
		if c.agent != "" && strings.HasPrefix(path, "/missions/") {
			req.Header.Set("X-Openswarm-Agent", c.agent)
		}
	}
	res, err := directHTTP.Do(req)
	if err != nil {
		return nil, errors.New("Could not reach OpenSwarm. Check SWARM_API and connectivity.")
	}
	defer res.Body.Close()
	limit := int64(maxJSON)
	if res.StatusCode == 429 {
		limit = 4096
	}
	b, err := bounded(res.Body, limit)
	if res.StatusCode == 429 {
		return nil, responseError(res, path, method, b)
	}
	if err != nil {
		return nil, errors.New("API response too large or interrupted")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, responseError(res, path, method, b)
	}
	return parseObject(b)
}

func (c *client) get(path string) (object, error) { return c.request("GET", path, nil, false) }

func (c *client) post(path string, body object) (object, error) {
	return c.request("POST", path, body, false)
}

func (c *client) removalRead(path string) (object, error) {
	o, err := c.get(path)
	if e, ok := err.(*failure); ok && e.status == 429 && e.retryAfter > 0 && e.retryAfter <= 60 {
		time.Sleep(time.Duration(e.retryAfter) * time.Second)
		return c.get(path)
	}
	return o, err
}

func (c *client) verify(owner, device string, establishing bool) error {
	if !uuid.MatchString(owner) || !uuid.MatchString(device) {
		return errors.New("Invalid participant identity")
	}
	if !establishing && !c.developer {
		a, err := c.account()
		if err != nil {
			return err
		}
		if a.str("owner") != owner || a.str("agent") != device {
			return errors.New("Credential identity changed. Sign in again.")
		}
	}
	return nil
}

func (c *client) identity(establishing bool) (object, error) {
	o, err := c.get("/tokens/current")
	if err != nil {
		return nil, err
	}
	if err := c.verify(o.str("owner"), o.str("agent"), establishing); err != nil {
		return nil, err
	}
	return o.pick("owner", "agent", "tokenExpiresAt"), nil
}

// A planned run must end before its device grant does. Never extend a
// credential, silently replace the actor or infer expiry from a lease.
func checkCoverage(identity object, until string, now time.Time) error {
	end, err := time.Parse(time.RFC3339, until)
	if err != nil || !end.After(now) {
		return errors.New("Use a future RFC3339 timestamp with --until")
	}
	expires, err := time.Parse(time.RFC3339, identity.str("tokenExpiresAt"))
	if err != nil {
		return problem("expiry_unknown", "Cannot confirm this login's expiry. Pause the run and check the device grant.")
	}
	if !expires.After(end) {
		return problem("login_too_short", "Login expires at "+expires.UTC().Format(time.RFC3339)+". Pause the run and arrange a grant covering the planned finish.")
	}
	return nil
}

func (c *client) agents(profile string, connect bool) (object, error) {
	path := "/agents"
	method := "GET"
	var body object
	if connect {
		body = object{"profile": profile}
		method = "POST"
	} else if profile != "" {
		path += "?profile=" + url.QueryEscape(profile)
	}
	result, err := c.request(method, path, body, false)
	if err != nil {
		return nil, err
	}
	device := result.str("device")
	if err := c.verify(result.str("owner"), device, false); err != nil {
		return nil, err
	}
	ids := map[string]bool{device: true}
	names := map[string]bool{}
	agents := result.list("agents")
	invalid := errors.New("Invalid agent connections")
	if agents == nil {
		return nil, invalid
	}
	for i, item := range agents {
		row := asObject(item)
		name, id := row.str("profile"), row.str("agent")
		if !agentName.MatchString(name) || names[name] || !uuid.MatchString(id) || ids[id] {
			return nil, invalid
		}
		names[name] = true
		ids[id] = true
		agents[i] = row.pick("profile", "agent")
	}
	return result.pick("device", "owner", "agents", "tokenExpiresAt"), nil
}

func (c *client) selectAgent(profile string, connect bool) (object, error) {
	if profile == "" {
		return c.identity(false)
	}
	o, err := c.agents(profile, connect)
	if err != nil {
		return nil, err
	}
	rows := o.list("agents")
	if len(rows) == 0 {
		return nil, errors.New("Connect this agent with openswarm --agent " + profile + " join SLUG")
	}
	if len(rows) != 1 || asObject(rows[0]).str("profile") != profile {
		return nil, errors.New("Unexpected agent connection")
	}
	c.agent = asObject(rows[0]).str("agent")
	return o.pick("owner", "device", "tokenExpiresAt").merge(object{"agent": c.agent, "profile": profile}), nil
}

func (c *client) editor(in invocation) (object, error) {
	f := in.flags
	if in.arg() == "reading" {
		if f["mission"] != "beyond-neptune" || !uuid.MatchString(f["reservation"]) || len(in.args) != 1 || in.on("reading") {
			return nil, errors.New("Use editor reading --mission beyond-neptune --reservation ID")
		}
		for key := range f {
			if !oneOf(key, "json", "mission", "reservation") {
				return nil, errors.New("Unexpected option for editor reading")
			}
		}
		return readEssay(f["reservation"])
	}
	if in.on("reading") && (in.arg() != "sources" || !hash.MatchString(f["reading"])) {
		return nil, errors.New("Use --reading with the receipt from editor reading when selecting journal sources")
	}
	if !c.developer || os.Getenv("SWARM_API") == "" {
		return nil, errors.New("Set SWARM_API and SWARM_TOKEN for this editor session")
	}
	if !in.on("mission") {
		return nil, errors.New("Expected --mission SLUG")
	}
	root := "/missions/" + f["mission"]
	view, sources := in.arg(), in.args[1:]
	q := url.Values{}
	for k, v := range f {
		if !oneOf(k, "mission", "reservation", "json", "reading") {
			q.Set(k, v)
		}
	}
	if oneOf(view, "explore", "search") {
		return c.get(root + "/" + view + "?" + q.Encode())
	}
	if view == "inspect" {
		if len(sources) != 1 || !oid.MatchString(sources[0]) {
			return nil, errors.New("Expected one full commit ID")
		}
		return c.get(root + "/contributions/" + sources[0] + "?" + q.Encode())
	}
	if !uuid.MatchString(f["reservation"]) {
		return nil, errors.New("Expected --reservation ID")
	}
	path := root + "/editor/reservations/" + f["reservation"]
	if view == "sources" {
		if len(sources) == 0 {
			return nil, errors.New("Expected full commit IDs")
		}
		for _, id := range sources {
			if !oid.MatchString(id) {
				return nil, errors.New("Expected full commit IDs")
			}
		}
		payload := object{"oids": sources}
		if in.on("reading") {
			payload["reading"] = f["reading"]
		}
		return c.post(path+"/sources", payload)
	}
	if !oneOf(view, "changes", "reports", "discoveries", "journal") || len(sources) > 0 {
		return nil, errors.New("Expected reading, changes, reports, discoveries, journal, sources, explore, search or inspect")
	}
	q.Set("view", view)
	return c.get(path + "/research?" + q.Encode())
}
