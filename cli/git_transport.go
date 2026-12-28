package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	msb "github.com/superradcompany/microsandbox/sdk/go"
)

const packLimit = 5 * MiB

var (
	repositoryName = regexp.MustCompile(`^[a-z0-9_-]+/[a-z0-9_-]+$`)
	ticketPattern  = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
	packetHeader   = regexp.MustCompile(`^[0-9a-f]{4}$`)
	fetchOption    = regexp.MustCompile(`^(agent=git/[\w. ()-]+|object-format=sha1|thin-pack|no-progress|ofs-delta|wait-for-done|sideband-all|deepen 1|shallow [0-9a-f]{40}|done)$`)
	pushOption     = regexp.MustCompile(`^(report-status(-v2)?|side-band-64k|quiet|ofs-delta|object-format=sha1|agent=git/[\w.()-]+)$`)
	refusal        = regexp.MustCompile(`^unpack ng bad request: ([a-z_]{1,64}|invalid pack, parent or snapshot)$`)
	remoteReason   = regexp.MustCompile(`remote unpack failed: ([\w .,-]{1,140})`)
)

type admissionRefused struct{ reason string }

func (e admissionRefused) Error() string { return e.reason }

func validateRepo(info object, origin string) error {
	u, err := trustedURL(info.str("url"))
	if err != nil {
		return err
	}
	if !repositoryName.MatchString(info.str("repo")) || info.str("url") != u.Scheme+"://"+u.Host+"/"+info.str("repo")+".git" || u.Scheme != "https" && !strings.HasPrefix(origin, "http://") || !oid.MatchString(info.str("instructions")) {
		return errors.New("Unexpected repository mapping")
	}
	return nil
}

func packets(b []byte) ([]string, error) {
	var lines []string
	for len(b) >= 4 && packetHeader.Match(b[:4]) {
		n, _ := strconv.ParseInt(string(b[:4]), 16, 32)
		if n == 0 && len(b) == 4 {
			return lines, nil
		}
		if n == 1 {
			b = b[4:]
			continue
		}
		if n < 5 || n > int64(len(b)) {
			break
		}
		lines = append(lines, strings.TrimSuffix(string(b[4:n]), "\n"))
		b = b[n:]
	}
	return nil, errors.New("Invalid Git packet")
}

func fetchBody(body []byte, discovery bool, tip, ref string) ([]byte, error) {
	lines, err := packets(body)
	if err != nil || len(lines) == 0 {
		return nil, errors.New("Invalid Git packet")
	}
	if discovery {
		hasPrefix := false
		for _, l := range lines[1:] {
			if strings.HasPrefix(l, "ref-prefix ") {
				hasPrefix = true
			}
		}
		if lines[0] != "command=ls-refs" || hasPrefix && !oneOf("ref-prefix "+ref, lines[1:]...) {
			return nil, errors.New("Unexpected Git discovery request")
		}
		prefix := "ref-prefix " + ref + "\n"
		return []byte(fmt.Sprintf("0014command=ls-refs\n0001%04x%s0000", len(prefix)+4, prefix)), nil
	}
	args := lines[1:]
	invalid := errors.New("Unexpected Git fetch request")
	if lines[0] != "command=fetch" || !oneOf("want "+tip, args...) || !oneOf("deepen 1", args...) || !oneOf("done", args...) {
		return nil, invalid
	}
	for _, line := range args {
		if line != "want "+tip && !fetchOption.MatchString(line) {
			return nil, invalid
		}
	}
	return body, nil
}

func checkPush(body []byte, tip, ref string) error {
	invalid := errors.New("Expected one create-only Git command and a bounded pack")
	if len(body) < 4 || !packetHeader.Match(body[:4]) {
		return invalid
	}
	n, _ := strconv.ParseInt(string(body[:4]), 16, 32)
	if n < 5 || n+4 > 2048 || int(n)+4+32 >= len(body) || string(body[n:n+8]) != "0000PACK" {
		return invalid
	}
	line := string(body[4:n])
	caps, ok := strings.CutPrefix(line, strings.Repeat("0", 40)+" "+tip+" "+ref+"\x00")
	if !ok {
		return invalid
	}
	options := strings.Split(strings.TrimPrefix(caps, " "), " ")
	if !oneOf("report-status", options...) && !oneOf("report-status-v2", options...) {
		return invalid
	}
	for _, v := range options {
		if !pushOption.MatchString(v) {
			return invalid
		}
	}
	pack := body[n+4:]
	version, count := binary.BigEndian.Uint32(pack[4:]), binary.BigEndian.Uint32(pack[8:])
	if len(pack) > packLimit || version != 2 && version != 3 || count < 1 || count > maxObjects {
		return invalid
	}
	return nil
}

// An SDK pipe can ask for one exchange for one tip. The host chooses the
// endpoint, protocol headers and credentials. Only pack data crosses back.
type gitExchange struct {
	remote, tip, ref, ticket string
	refusal                  error
}

func (x *gitExchange) exchange(ctx context.Context, step int, body []byte) ([]byte, error) {
	first, push := step == 0, x.ticket != ""
	if step > 2 || push && step > 1 || first != (len(body) == 0) {
		return nil, errors.New("Unexpected Git transfer sequence")
	}
	service := "git-upload-pack"
	if push {
		service = "git-receive-pack"
	}
	mime := "application/x-" + service + "-"
	method, route, accept := "POST", service, mime+"result"
	if first {
		method, route, accept = "GET", "info/refs?service="+service, mime+"advertisement"
	} else if push {
		if err := checkPush(body, x.tip, x.ref); err != nil {
			return nil, err
		}
	} else {
		var err error
		body, err = fetchBody(body, step == 1, x.tip, x.ref)
		if err != nil {
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, x.remote+"/"+route, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("User-Agent", "git/openswarm")
	if push {
		req.Header.Set("Authorization", "Bearer "+x.ticket)
	} else {
		req.Header.Set("Git-Protocol", "version=2")
	}
	if !first {
		req.Header.Set("Content-Type", mime+"request")
	}
	res, err := directHTTP.Do(req)
	if err != nil {
		return nil, errors.New("Git transfer interrupted")
	}
	defer res.Body.Close()
	typ, _, _ := strings.Cut(res.Header.Get("Content-Type"), ";")
	if res.StatusCode != 200 || typ != accept {
		return nil, fmt.Errorf("Git server refused the transfer (%d)", res.StatusCode)
	}
	max := int64(65536)
	if step == 2 {
		max = 8 * MiB
	}
	reply, err := bounded(res.Body, max)
	if err != nil {
		return nil, errors.New("Git response exceeds the transfer limit")
	}
	if len(reply) == 0 {
		return nil, errors.New("Missing Git response")
	}
	if push && bytes.Contains(reply, []byte(x.ticket)) {
		return nil, errors.New("Unexpected credential in Git response")
	}
	if step == 1 {
		lines, err := packets(reply)
		if err != nil {
			return nil, err
		}
		if !push && !oneOf(x.tip+" "+x.ref, lines...) {
			return nil, errors.New("Git server returned a different tip")
		}
		if push && len(lines) == 2 {
			m := refusal.FindStringSubmatch(lines[0])
			if m != nil && lines[1] == "ng "+x.ref+" bad request: "+m[1] {
				x.refusal = admissionRefused{m[1]}
			}
		}
	}
	return reply, nil
}

func (g *gitRepo) transfer(tip, ref, ticket string) error {
	if err := validateRepo(g.info, g.api.origin); err != nil {
		return err
	}
	if !oid.MatchString(tip) {
		return errors.New("Invalid Git object")
	}
	mode := "fetch"
	max := uint32(65536)
	if ticket != "" {
		if tip == g.info.str("instructions") || ref != "refs/swarm/c/"+tip || len(ticket) > 4096 || !ticketPattern.MatchString(ticket) {
			return errors.New("Invalid Git grant")
		}
		mode = "push"
		max = packLimit + 2048
	}
	x := gitExchange{remote: g.info.str("url"), tip: tip, ref: ref, ticket: ticket}
	timeout := min(120*time.Second, g.guest.budget())
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	j, err := g.guest.stream(ctx, helperCommand("git_bridge", mode, tip, ref), guestOptions{cwd: repo, pipe: true, timeout: timeout})
	if err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			j.abort()
		} else {
			_ = j.Close()
		}
		_ = j.stdin.Close()
	}()
	var frame, diagnostics []byte
	step := 0
	for {
		event, err := j.Recv(ctx)
		if err != nil {
			return errors.New("Disconnected Git transfer")
		}
		switch event.Kind {
		case msb.ExecEventStderr:
			diagnostics = append(diagnostics, event.Data[:min(len(event.Data), 8192-len(diagnostics))]...)
		case msb.ExecEventExited:
			complete = true
			if x.refusal != nil {
				return x.refusal
			}
			if event.ExitCode == 0 && step >= 2 && len(frame) == 0 {
				return nil
			}
			if reason := remoteReason.FindSubmatch(diagnostics); reason != nil {
				return fmt.Errorf("Git transfer failed: %s", reason[1])
			}
			return errors.New("Git transfer failed")
		case msb.ExecEventFailed, msb.ExecEventDone, msb.ExecEventStdinError:
			return errors.New("Disconnected Git transfer")
		case msb.ExecEventStdout:
			if len(frame)+len(event.Data) > int(max)+4 {
				return errors.New("Oversized Git request")
			}
			frame = append(frame, event.Data...)
			if len(frame) < 4 {
				continue
			}
			n := binary.BigEndian.Uint32(frame[:4])
			if n > max {
				return errors.New("Oversized Git request")
			}
			if len(frame) < 4+int(n) {
				continue
			}
			if len(frame) != 4+int(n) {
				return errors.New("Unexpected pipelined Git request")
			}
			reply, err := x.exchange(ctx, step, frame[4:])
			if err != nil {
				return err
			}
			var header [4]byte
			binary.BigEndian.PutUint32(header[:], uint32(len(reply)))
			if err := writeChunks(j.stdin, header[:]); err != nil {
				return err
			}
			if err := writeChunks(j.stdin, reply); err != nil {
				return err
			}
			frame = frame[:0]
			step++
		}
	}
}
