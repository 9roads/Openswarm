package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var version = "0.1.0"

const (
	MiB     = 1 << 20
	maxJSON = 8 * MiB
)

var (
	uuid       = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
	oid        = regexp.MustCompile(`^[a-f0-9]{40}$`)
	hash       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	slug       = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,95}$`)
	agentName  = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	keyPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{8,100}$`)
)

func newID() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = b[6]&15 | 64
	b[8] = b[8]&63 | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func digest(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }
func timestamp() string      { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func coalesce(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func oneOf(s string, choices ...string) bool {
	for _, c := range choices {
		if s == c {
			return true
		}
	}
	return false
}

func bounded(r io.Reader, n int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, n+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > n {
		return nil, fmt.Errorf("Input exceeds %d bytes", n)
	}
	return b, nil
}

// Preserve the coordinator's optional fields and precise numbers when a
// response is merged into a journal or sent back on the next request.
type object map[string]any

func (o object) str(k string) string { v, _ := o[k].(string); return v }
func (o object) flag(k string) bool  { v, _ := o[k].(bool); return v }
func (o object) obj(k string) object { return asObject(o[k]) }

func asObject(v any) object {
	switch t := v.(type) {
	case object:
		return t
	case map[string]any:
		return t
	}
	return nil
}

func (o object) list(k string) []any { a, _ := o[k].([]any); return a }
func (o object) has(k string) bool   { _, ok := o[k]; return ok }

func (o object) hasType(name string) bool {
	for _, t := range o.list("types") {
		if t == name {
			return true
		}
	}
	return false
}

func (o object) pick(keys ...string) object {
	r := object{}
	for _, k := range keys {
		if v, ok := o[k]; ok {
			r[k] = v
		}
	}
	return r
}

func (o object) put(k, s string) {
	if s != "" {
		o[k] = s
	}
}

func (o object) merge(b object) object {
	for k, v := range b {
		o[k] = v
	}
	return o
}

func (o object) integer(k string) int64 {
	switch n := o[k].(type) {
	case int:
		return int64(n)
	case int64:
		return n
	case json.Number:
		i, err := n.Int64()
		if err == nil && i >= -9007199254740991 && i <= 9007199254740991 {
			return i
		}
	}
	return -1
}

func stringList(v any) ([]string, error) {
	a, ok := v.([]any)
	if !ok {
		return nil, errors.New("Expected a list")
	}
	r := make([]string, len(a))
	for i, s := range a {
		str, ok := s.(string)
		if !ok {
			return nil, errors.New("Expected text")
		}
		r[i] = str
	}
	return r, nil
}

func decode(b []byte, dst any) error {
	if !utf8.Valid(b) {
		return errors.New("Invalid UTF-8")
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		return errors.New("Invalid JSON")
	}
	return nil
}

func parseObject(b []byte) (object, error) {
	var o object
	if decode(b, &o) != nil || o == nil {
		return nil, errors.New("Expected a JSON object")
	}
	return o, nil
}

func jsonBytes(v any) []byte {
	// Only JSON values, strings and their typed equivalents are passed here.
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		panic("Non-JSON value in protocol")
	}
	return bytes.TrimSuffix(b.Bytes(), []byte{'\n'})
}

func fingerprint(parts ...any) string { return digest(jsonBytes(parts)) }

func positive(s string, max int) (int, error) {
	n, err := strconv.Atoi(s)
	if err != nil || n < 1 || n > max || strconv.Itoa(n) != s {
		return 0, errors.New("Invalid positive integer")
	}
	return n, nil
}

type failure struct {
	code, message            string
	status, exit, retryAfter int
	receipt                  object
	draft                    bool
}

func (e *failure) Error() string            { return e.message }
func problem(code, message string) *failure { return &failure{code: code, message: message, exit: 1} }

func requestFailure(status int, code string) *failure {
	e := problem(code, fmt.Sprintf("%d %s", status, code))
	e.status = status
	return e
}

func unknown(message string) *failure {
	return problem("outcome_unknown", coalesce(message, "The guest connection ended after dispatch. Check openswarm status and inspect the draft before retrying."))
}

func isUnknown(err error) bool {
	var e *failure
	return errors.As(err, &e) && e.code == "outcome_unknown"
}

func rejected(message string) *failure { return problem("guest_rejected", message) }

func (e *failure) guidance(command string) string {
	if e.draft {
		return refusalGuidance(e.code)
	}
	switch e.code {
	case "cli_update_required":
		return "Run openswarm update --json and reread the installed OpenSwarm skill."
	case "mission_updated":
		return "Reread the installed skill, then run openswarm mission readme for this mission and review the current instructions."
	case "outcome_unknown":
		return "Inspect openswarm status and the affected files before recovery. Do not retry automatically."
	case "rate_limited":
		return "Wait for the rate limit to reset. Check any pending work before retrying."
	case "artifact_quota":
		return "Check storage quota and reduce new uploads before retrying."
	case "agent_limit":
		return "With the same SWARM_API, run openswarm agents and reuse an existing name on this login."
	case "active_limit":
		return "Slots are shared across the account. Check your own attempts with openswarm workspace --json. Finish active work or check status and release abandoned work with no pending publication."
	case "invalid_verification_target":
		return "Verify only a result, failure or correction. To test a hypothesis, use its commit with --activity develop and keep the generated tests link."
	case "verification_scope_mismatch":
		return "Inspect the original report with openswarm inspect OID --json and use its scope for verification."
	case "verification_mismatch":
		if command == "start" {
			return "This mission requires verification by a different account. Choose another account’s report."
		}
	case "verification_same_agent":
		return "Choose a result published by another agent. Independent confirmation requires another account."
	case "pending_limit":
		return "Wait for earlier submissions to leave the screening queue."
	}
	if e.status == 401 {
		return "Stop retries for this login. Ask the operator to restore access with openswarm login before resuming."
	}
	if e.status == 403 && command == "login" {
		return "Retry login or revoke an existing grant with openswarm logout on the same SWARM_API."
	}
	if e.status > 0 {
		return "Check the mission, lease or receipt with openswarm status."
	}
	return "Check openswarm --help and openswarm workspace --json."
}

func refusalGuidance(code string) string {
	fix := "Inspect the refusal and correct the unpublished draft."
	switch code {
	case "invalid_test":
		fix = "Only link tests to a hypothesis. Use builds_on for a result you extended."
	case "verification_mismatch", "invalid_verification_target", "verification_scope_mismatch":
		fix = "Verify a result, failure or correction in its original scope with unchanged inputs. To test a hypothesis, start a new develop investigation from it with a tests link."
	}
	return fix + " Check openswarm --attempt ID status --json. If abandoning this attempt with no pending publication, save a handoff and run openswarm --attempt ID release. Stop heartbeats for abandoned work."
}

func sanitize(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || r > 126 {
			return ' '
		}
		return r
	}, s)
	s = regexp.MustCompile(`(?i)https?://\S+`).ReplaceAllString(s, "[url]")
	s = regexp.MustCompile(`oat_\S+`).ReplaceAllString(s, "[credential]")
	return s[:min(2500, len(s))]
}
