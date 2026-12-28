package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

var storageHTTP = &http.Client{Timeout: 5 * time.Minute, Transport: directHTTP.Transport, CheckRedirect: directHTTP.CheckRedirect}
var bucketName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$`)
var generation = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)

func (g *gitRepo) storageURL(kind, raw, id string) (string, error) {
	info := g.info.obj("storage")
	bucket, origin := info.str("bucket"), info.str("origin")
	mission := g.info.str("slug")
	if info == nil {
		return "", errors.New("No permitted storage endpoint")
	}
	base, err := trustedURL(origin)
	if err != nil || origin != base.Scheme+"://"+base.Host || !slug.MatchString(mission) || !bucketName.MatchString(bucket) || origin != "https://storage.googleapis.com" && !(base.Scheme == "http" && strings.HasPrefix(g.api.origin, "http://")) {
		return "", errors.New("Unexpected storage endpoint")
	}
	if len(raw) > 32768 || strings.IndexFunc(raw, unicode.IsSpace) >= 0 || strings.ContainsAny(raw, "#\\") {
		return "", errors.New("Unexpected storage URL")
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Scheme+"://"+u.Host != origin {
		return "", errors.New("Unexpected storage URL")
	}
	path := u.EscapedPath()
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return "", errors.New("Invalid storage parameters")
	}
	single := func(name, value string) bool { return len(q[name]) == 1 && q.Get(name) == value }
	switch kind {
	case "session":
		if !uuid.MatchString(id) || path != "/upload/storage/v1/b/"+bucket+"/o" || !single("name", "staging/"+mission+"/"+id) || !single("uploadType", "resumable") || len(q["upload_id"]) != 1 || q.Get("upload_id") == "" {
			return "", errors.New("Unexpected upload session")
		}
	case "upload":
		key, ok := strings.CutPrefix(path, "/"+bucket+"/staging/"+mission+"/")
		if !ok || !uuid.MatchString(key) || !single("X-Goog-Algorithm", "GOOG4-RSA-SHA256") {
			return "", errors.New("Unexpected LFS upload URL")
		}
	case "download":
		key := "protected/" + mission + "/"
		prefix := "/" + bucket + "/" + key
		if u.Scheme == "http" {
			prefix = "/storage/v1/b/" + bucket + "/o/" + url.PathEscape(key)
		}
		artifact, ok := strings.CutPrefix(path, prefix)
		if !ok || !uuid.MatchString(artifact) || id != "" && artifact != id || len(q["generation"]) != 1 || !generation.MatchString(q.Get("generation")) {
			return "", errors.New("Expected the pinned storage generation")
		}
	default:
		return "", errors.New("Unknown storage operation")
	}
	return raw, nil
}

type transfer struct {
	g          *guest
	name, kind string
}

func (t transfer) root() string {
	if t.kind == "lfs" {
		return repo
	}
	return t.g.root
}

func (t transfer) command(action string, args ...string) []string {
	return append(helperCommand("transfer", action, t.root(), t.kind, t.name), args...)
}

func (t transfer) probe(blob string) (*content, error) {
	data, err := t.g.run(t.command("probe", blob), guestOptions{cwd: t.root(), max: 256})
	if err != nil {
		return nil, err
	}
	var obj *content
	if decode(data, &obj) != nil || obj != nil && !obj.valid() {
		return nil, errors.New("Invalid transfer size or digest")
	}
	return obj, nil
}

func intString(n int64) string { return strconv.FormatInt(n, 10) }

// Check the digest before giving storage the final frame, even when resuming.
func (t transfer) chunks(file content, send func(int64, []byte) error) error {
	if !file.valid() {
		return errors.New("Invalid transfer size or digest")
	}
	hash := sha256.New()
	for start := int64(0); start < file.Size; start += 8 * MiB {
		n := min(file.Size-start, 8*MiB)
		cmd := t.command("read", intString(start), intString(n), intString(file.Size))
		b, err := t.g.run(cmd, guestOptions{cwd: t.root(), max: int(n)})
		if err != nil {
			return err
		}
		if int64(len(b)) != n {
			return errors.New("Invalid transfer frame")
		}
		hash.Write(b)
		if start+n == file.Size && hex.EncodeToString(hash.Sum(nil)) != file.OID {
			return errors.New("Guest file changed during upload")
		}
		if err := send(start, b); err != nil {
			return err
		}
	}
	return nil
}

func (t transfer) receive(file content, body io.Reader, expect string) error {
	if !file.valid() {
		return errors.New("Invalid transfer size or digest")
	}
	timeout := t.g.budget()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	j, err := t.g.stream(ctx, t.command("receive", intString(file.Size), file.OID, expect), guestOptions{cwd: t.root(), pipe: true, timeout: timeout})
	if err != nil {
		return err
	}
	hash := sha256.New()
	// Never forward the extra byte used to check EOF. An oversized response
	// ending in '!' must not be interpreted by the guest as our confirmation.
	n, copyErr := io.CopyBuffer(io.MultiWriter(j.stdin, hash), io.LimitReader(body, file.Size), make([]byte, 65536))
	var extra [1]byte
	overflow := false
	if copyErr == nil && n == file.Size {
		read, err := io.ReadFull(body, extra[:])
		overflow = read != 0
		if err != io.EOF {
			copyErr = err
		}
	}
	confirmed := !overflow && copyErr == nil && n == file.Size && hex.EncodeToString(hash.Sum(nil)) == file.OID
	if confirmed {
		copyErr = writeChunks(j.stdin, []byte("!"))
	}
	closeErr := j.stdin.Close()
	status, waitErr := j.Wait(ctx)
	if waitErr != nil {
		j.abort()
	} else {
		_ = j.Close()
	}
	if !confirmed {
		if overflow {
			return rejected("Download exceeds declared size")
		}
		if copyErr != nil {
			return rejected("Download interrupted before verification")
		}
		return rejected("Download digest mismatch")
	}
	if waitErr != nil || copyErr != nil || closeErr != nil {
		return unknown("Check the guest destination before retrying the transfer.")
	}
	if status != 0 {
		return rejected("Guest refused the download or destination")
	}
	return nil
}

func (t transfer) download(raw string, file content, expect string) error {
	if !file.valid() {
		return errors.New("Invalid transfer size or digest")
	}
	if err := t.g.disk(file.Size); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), t.g.budget())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return errors.New("Invalid download destination")
	}
	req.Header.Set("Accept-Encoding", "identity")
	response, err := storageHTTP.Do(req)
	if err != nil {
		return errors.New("Download interrupted")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || response.ContentLength >= 0 && response.ContentLength != file.Size || !oneOf(response.Header.Get("Content-Encoding"), "", "identity") {
		return fmt.Errorf("Unexpected download response (%d)", response.StatusCode)
	}
	return t.receive(file, response.Body, expect)
}
