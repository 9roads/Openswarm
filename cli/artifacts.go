package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const artifactMedia = "application/octet-stream"

type artifacts struct {
	pub *publication
	git *gitRepo
}

func (a *artifacts) target() (transfer, error) {
	name := a.pub.info.str("artifactPath")
	allowed, err := stringList(a.pub.info["files"])
	if err != nil || name == "swarm.json" || !recordPath.MatchString(name) || !oneOf(name, allowed...) {
		return transfer{}, errors.New("This mission does not accept artifacts")
	}
	return transfer{a.git.guest, name, "record"}, nil
}

var receivedRange = regexp.MustCompile(`^bytes=0-([0-9]+)$`)
var badOffset = errors.New("Invalid upload offset")

func acknowledged(res *http.Response, max int64) (int64, error) {
	if res.StatusCode != 308 || res.Header.Values("Location") != nil {
		return 0, errors.New("Unexpected storage response")
	}
	ranges := res.Header.Values("Range")
	if len(ranges) == 0 {
		return 0, nil
	}
	m := receivedRange.FindStringSubmatch(ranges[0])
	if len(ranges) != 1 || m == nil {
		return 0, badOffset
	}
	n, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || n >= max {
		return 0, badOffset
	}
	return n + 1, nil
}

func sendFrame(raw string, offset, size int64, data []byte) (int64, bool, error) {
	limit := 120 * time.Second
	end := offset + int64(len(data))
	span := "*"
	if data == nil {
		limit = 30 * time.Second
		end = size
	} else {
		span = intString(offset) + "-" + intString(end-1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "PUT", raw, bytes.NewReader(data))
	if err != nil {
		return 0, false, errors.New("Invalid upload destination")
	}
	if data != nil {
		req.Header.Set("Content-Type", artifactMedia)
	}
	req.Header.Set("Content-Range", "bytes "+span+"/"+intString(size))
	res, err := storageHTTP.Do(req)
	if err != nil {
		return 0, false, errors.New("Interrupted upload. Run artifact add again to resume.")
	}
	res.Body.Close()
	// A completed session can disappear. Confirm via the authenticated API.
	if end == size && res.StatusCode/100 == 2 || res.StatusCode == 404 || res.StatusCode == 410 {
		return size, true, nil
	}
	next, err := acknowledged(res, end)
	return next, false, err
}

func (a *artifacts) stage(src transfer, file content, state string) (string, error) {
	var session object
	if exists(state) {
		saved, err := readRecord(state)
		if err != nil {
			return "", err
		}
		session = saved
	}
	resume := session.has("url")
	if !resume {
		key := session.str("key")
		if session == nil {
			key = newID()
			if err := save(state, object{"key": key}); err != nil {
				return "", err
			}
		}
		if !uuid.MatchString(key) {
			return "", errors.New("Invalid artifact reservation key")
		}
		res, err := a.pub.api.post(a.pub.path+"/artifacts", object{"key": key, "sha256": file.OID, "size": file.Size, "mediaType": artifactMedia})
		if err != nil {
			if e, ok := err.(*failure); ok && e.status == 409 && e.code == "reservation_closed" {
				_ = os.Remove(state)
			}
			return "", err
		}
		session = res.pick("id", "url")
	}
	id := session.str("id")
	raw, err := a.git.storageURL("session", session.str("url"), id)
	if err != nil {
		return "", err
	}
	if !resume {
		if err := save(state, session); err != nil {
			return "", err
		}
	}
	if session.flag("uploaded") {
		return id, nil
	}
	var offset int64
	if session.has("offset") {
		offset = session.integer("offset")
	}
	// The emulator closes a session on a status probe. Only production
	// storage supports querying the offset after a lost response.
	if resume && strings.HasPrefix(raw, "https:") {
		offset, _, err = sendFrame(raw, 0, file.Size, nil)
		if err != nil {
			return "", err
		}
	}
	if offset < 0 || offset > file.Size {
		return "", badOffset
	}
	if offset == file.Size {
		return id, nil
	}
	complete := errors.New("session closed")
	err = src.chunks(file, func(start int64, b []byte) error {
		end := start + int64(len(b))
		if offset >= end {
			return nil
		}
		next, done, err := sendFrame(raw, offset, file.Size, b[offset-start:])
		if err != nil {
			return err
		}
		if done {
			return complete
		}
		interrupted := errors.New("Interrupted upload. Run artifact add again to resume.")
		if next <= offset {
			return interrupted
		}
		offset = next
		session["offset"] = offset
		if err := save(state, session); err != nil {
			return err
		}
		if offset < end {
			return interrupted
		}
		return nil
	})
	if err != nil && err != complete {
		return "", err
	}
	session["uploaded"] = true
	return id, save(state, session)
}

type artifactPointer struct {
	record object
	state  string
	data   []byte
	file   content
}

func (a *artifacts) upload(src transfer, file content) (*artifactPointer, error) {
	state := filepath.Join(a.git.common, "upload-"+digest([]byte(a.git.file+":"+file.OID)))
	id, err := a.stage(src, file, state)
	if err != nil {
		return nil, err
	}
	pointer, err := a.pub.api.post(a.pub.path+"/artifacts/"+id+"/complete", object{})
	if err != nil {
		// Discard the reservation only when the server definitively rejected
		// this generation. Retain the ID across proxy errors and timeouts.
		if e, ok := err.(*failure); ok && (e.status == 404 && e.code == "unknown_artifact" || e.status == 413 && e.code == "artifact_overflow" || e.status == 422 && oneOf(e.code, "verification_failed", "generation_changed", "missing_generation", "artifact_overflow", "wrong_artifact_size", "digest_mismatch")) {
			_ = os.Remove(state)
		}
		return nil, err
	}
	if pointer.has("state") {
		return nil, errors.New("Artifact " + id + " is verifying. Run this command again after reconciliation.")
	}
	if pointer.integer("v") != 1 || pointer.str("artifact") != id || pointer.str("sha256") != file.OID || pointer.integer("size") != file.Size || pointer.str("mediaType") != artifactMedia {
		return nil, errors.New("Verification did not complete")
	}
	record := pointer.pick("v", "artifact", "sha256", "size", "mediaType")
	data := append(jsonBytes(record), '\n')
	return &artifactPointer{record, state, data, content{digest(data), int64(len(data))}}, nil
}

func (a *artifacts) add(path string) (object, error) {
	target, err := a.target()
	if err != nil {
		return nil, err
	}
	if current, err := target.probe(""); err != nil {
		return nil, err
	} else if current != nil {
		return nil, errors.New("Move the existing pointer first")
	}
	src := transfer{a.git.guest, path, "file"}
	input, err := src.probe("")
	if err != nil {
		return nil, err
	}
	if input == nil {
		return nil, errors.New("Missing guest artifact file")
	}
	result, err := a.upload(src, *input)
	if err != nil {
		return nil, err
	}
	if err := a.pub.mutate("", func() error { return target.receive(result.file, bytes.NewReader(result.data), "") }); err != nil {
		return nil, err
	}
	return result.record, os.Remove(result.state)
}

func (a *artifacts) get(id, path string) (object, error) {
	if a.pub.info.str("artifactPath") == "" || !uuid.MatchString(id) || !strings.HasPrefix(path, "scratch/") {
		return nil, errors.New("Select an artifact ID and a new destination under scratch/")
	}
	dest := transfer{a.git.guest, path, "file"}
	if current, err := dest.probe(""); err != nil {
		return nil, err
	} else if current != nil {
		return nil, errors.New("Destination exists")
	}
	info, err := a.pub.api.get(a.pub.path + "/artifacts/" + id)
	if err != nil {
		return nil, err
	}
	if info.integer("v") != 1 || info.str("artifact") != id {
		return nil, errors.New("Artifact identity changed")
	}
	raw, err := a.git.storageURL("download", info.str("url"), id)
	if err != nil {
		return nil, err
	}
	file := content{info.str("sha256"), info.integer("size")}
	if err := a.pub.mutate("", func() error { return dest.download(raw, file, "") }); err != nil {
		return nil, err
	}
	return object{"path": path, "sha256": file.OID, "size": file.Size}, nil
}

var committedRecord = regexp.MustCompile(`^100644 blob ([0-9a-f]{40})\t([a-z]+\.json)\n$`)

func (a *artifacts) externalize(state object, tip string) error {
	target, err := a.target()
	if err != nil {
		return err
	}
	name, g := target.name, a.git
	parents, err := g.run("rev-list", "--parents", "-1", tip)
	if err != nil {
		return err
	}
	entry, err := g.run("ls-tree", tip, "--", name)
	if err != nil {
		return err
	}
	match := committedRecord.FindStringSubmatch(entry)
	if match == nil || match[2] != name {
		return errors.New("Missing committed artifact file")
	}
	// Check bytes against the original blob even for skip-worktree files.
	input, err := target.probe(match[1])
	if err != nil {
		return err
	}
	expected := tip
	if state["base"] != nil {
		expected += " " + state.str("base")
	}
	status, err := g.run("status", "--porcelain")
	if err != nil {
		return err
	}
	head, err := g.head()
	if err != nil {
		return err
	}
	if input == nil || input.Size <= 2*MiB || state["pending"] != nil || strings.TrimSpace(parents) != expected || status != "" || head != tip {
		return errors.New("Expected a clean single commit containing oversized " + name)
	}
	result, err := a.upload(target, *input)
	if err != nil {
		return err
	}
	current, err := target.probe("")
	if err != nil {
		return err
	}
	head, err = g.head()
	if err != nil {
		return err
	}
	if current == nil || *current != *input || head != tip {
		return errors.New("Artifact or commit changed during upload")
	}
	return a.pub.mutate("", func() error {
		blob, err := g.runWith(guestOptions{input: result.data}, "hash-object", "-w", "--stdin")
		if err != nil {
			return err
		}
		index := g.guest.home + "/swarm-index-" + newID()
		defer func() { _, _ = g.guest.run([]string{"/bin/rm", "-f", "--", index}, guestOptions{}) }()
		opt := guestOptions{env: map[string]string{"GIT_INDEX_FILE": index}}
		if _, err := g.runWith(opt, "read-tree", tip); err != nil {
			return err
		}
		if _, err := g.runWith(opt, "update-index", "--cacheinfo", "100644", strings.TrimSpace(blob), name); err != nil {
			return err
		}
		raw, err := g.runWith(opt, "write-tree")
		if err != nil {
			return err
		}
		tree := strings.TrimSpace(raw)
		out, err := g.squash(state, tip, tree)
		if err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "Original commit saved at "+out.str("original"))
		if _, err := g.run("read-tree", tree); err != nil {
			return err
		}
		if err := target.receive(result.file, bytes.NewReader(result.data), input.OID); err != nil {
			return err
		}
		return os.Remove(result.state)
	})
}
