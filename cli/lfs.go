package main

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

// A fresh scoped token carries exactly one batch operation. The account grant
// stays on the coordinator even if an action refers to a different host.
func (g *gitRepo) lfsAction(file content, id string) (object, error) {
	path := "/missions/" + g.info.str("slug")
	operation := "download"
	if id != "" {
		operation = "upload"
	}
	scope := object{"operation": operation}
	scope.put("transfer", id)
	grant, err := g.api.post(path+"/lfs/credentials", scope)
	if err != nil {
		return nil, err
	}
	token := grant.str("token")
	if !validToken(token) || len(token) > 3000 {
		return nil, errors.New("Invalid scoped grant")
	}
	const media = "application/vnd.git-lfs+json"
	payload := object{"operation": operation, "transfers": []string{"basic"}, "hash_algo": "sha256", "objects": []content{file}}
	req, err := http.NewRequest("POST", g.api.origin+"/api/v1"+path+"/info/lfs/objects/batch", bytes.NewReader(jsonBytes(payload)))
	if err != nil {
		return nil, errors.New("Invalid LFS endpoint")
	}
	req.Header.Set("Accept", media)
	req.Header.Set("Content-Type", media)
	req.SetBasicAuth("openswarm-lfs", token)
	unavailable := errors.New("LFS batch request refused")
	res, err := directHTTP.Do(req)
	if err != nil {
		return nil, unavailable
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 || strings.SplitN(res.Header.Get("Content-Type"), ";", 2)[0] != media {
		return nil, unavailable
	}
	b, err := bounded(res.Body, 32768)
	if err != nil {
		return nil, unavailable
	}
	data, err := parseObject(b)
	items := data.list("objects")
	if err != nil || data.str("transfer") != "basic" || data.str("hash_algo") != "sha256" || len(items) != 1 {
		return nil, unavailable
	}
	item := asObject(items[0])
	if item.str("oid") != file.OID || item.integer("size") != file.Size || item["error"] != nil {
		return nil, errors.New("LFS object unavailable")
	}
	if id != "" && !item.has("actions") {
		return nil, nil
	}
	action := item.obj("actions").obj(operation)
	if !item.flag("authenticated") || action.integer("expires_in") < 1 || action.integer("expires_in") > 300 {
		return nil, errors.New("Invalid LFS action")
	}
	return action, nil
}

func (g *gitRepo) localObject(file content) (bool, error) {
	x, err := (transfer{g.guest, file.OID, "lfs"}).probe("")
	return x != nil && *x == file, err
}

func (g *gitRepo) uploadLFS(id string, file content) error {
	action, err := g.lfsAction(file, id)
	if err != nil || action == nil {
		return err
	}
	size := intString(file.Size)
	headers := object{"x-goog-content-length-range": size + "," + size, "x-goog-if-generation-match": "0"}
	if !bytes.Equal(jsonBytes(headers), jsonBytes(action["header"])) {
		return errors.New("Invalid LFS upload headers")
	}
	url, err := g.storageURL("upload", action.str("href"), "")
	if err != nil {
		return err
	}
	reader, writer := io.Pipe()
	req, err := http.NewRequest("PUT", url, reader)
	if err != nil {
		return errors.New("Invalid upload destination")
	}
	req.ContentLength = file.Size
	for k := range headers {
		req.Header.Set(k, headers.str(k))
	}
	done := make(chan error, 1)
	go func() {
		src := transfer{g.guest, file.OID, "lfs"}
		err := src.chunks(file, func(_ int64, b []byte) error { _, err := writer.Write(b); return err })
		_ = writer.CloseWithError(err)
		done <- err
	}()
	res, err := storageHTTP.Do(req)
	if res != nil {
		res.Body.Close()
	}
	_ = reader.Close()
	if sendErr := <-done; err != nil || sendErr != nil || res.StatusCode/100 != 2 {
		return errors.New("LFS upload interrupted. Retry openswarm push with the same commit.")
	}
	return nil
}

func (g *gitRepo) pull(paths []string) (object, error) {
	invalid := errors.New("Select specific data/ files for openswarm lfs pull")
	if g.info.obj("filePolicy").str("digest") != policyDigest || len(paths) == 0 || len(paths) > maxFiles {
		return nil, invalid
	}
	for i, path := range paths {
		if !strings.HasPrefix(path, "data/") || slices.Contains(paths[:i], path) {
			return nil, invalid
		}
	}
	tip, err := g.head()
	if err != nil {
		return nil, err
	}
	if strings.HasPrefix(g.guest.root, "/work/fetches/") && g.guest.root != "/work/fetches/"+tip {
		return nil, errors.New("The review checkout changed")
	}
	snap, err := g.snapshot(tip)
	if err != nil {
		return nil, err
	}
	tree, err := makeManifest(g.info, snap.Files)
	if err != nil {
		return nil, err
	}
	selected := make([]entry, len(paths))
	for i, path := range paths {
		for _, e := range tree {
			if e.Path == path {
				selected[i] = e
				break
			}
		}
		if selected[i].LFS == nil {
			return nil, errors.New("Expected a committed LFS pointer at each selected path")
		}
	}
	files := []object{}
	for _, e := range selected {
		file := *e.LFS
		target := transfer{g.guest, e.Path, "file"}
		current, err := target.probe("")
		if err != nil {
			return nil, err
		}
		if current == nil || *current != file {
			if current == nil || current.OID != e.SHA256 {
				return nil, errors.New("Refusing to overwrite a changed data file")
			}
			action, err := g.lfsAction(file, "")
			if err != nil {
				return nil, err
			}
			if action == nil || action.has("header") {
				return nil, errors.New("Invalid LFS download headers")
			}
			raw, err := g.storageURL("download", action.str("href"), "")
			if err != nil {
				return nil, err
			}
			// Invalidate the cached size of this pointer only. A staged edit or
			// conflict must survive a pull even when the working file is unchanged.
			index, err := g.run("ls-files", "--stage", "--", e.Path)
			if err != nil {
				return nil, err
			}
			if index != "100644 "+e.Blob+" 0\t"+e.Path+"\n" {
				return nil, errors.New("Refusing to overwrite a staged data file")
			}
			if _, err := g.run("update-index", "--cacheinfo", "100644", e.Blob, e.Path); err != nil {
				return nil, err
			}
			if err := target.download(raw, file, e.SHA256); err != nil {
				return nil, err
			}
		}
		files = append(files, object{"path": e.Path, "sha256": file.OID, "size": file.Size})
	}
	return object{"files": files}, nil
}

// Validate even a locally saved reservation before replaying it without a VM.
func (p *publication) recoverTransfer() (object, error) {
	pending := p.state.obj("pending")
	r := pending.obj("reservation")
	invalid := errors.New("Transfer reservation changed. Inspect the original attempt.")
	if r == nil || pending.has("transfer") || r.str("key") != pending.str("key") || !keyPattern.MatchString(r.str("key")) ||
		r.str("tip") != pending.str("tip") || r.str("attempt") != p.state.str("id") || r.integer("generation") != p.state.integer("generation") ||
		!r.has("base") || !bytes.Equal(jsonBytes(r["base"]), jsonBytes(p.state["base"])) || r.obj("filePolicy").str("digest") != policyDigest ||
		!bytes.Equal(jsonBytes(r["filePolicy"]), jsonBytes(p.info["filePolicy"])) || r.obj("files") == nil {
		return nil, invalid
	}
	var tree manifest
	var canonical any
	data := jsonBytes(r["manifest"])
	if decode(data, &tree) != nil || tree.validate(p.info, r.obj("files")) != nil || decode(jsonBytes(tree), &canonical) != nil {
		return nil, invalid
	}
	if _, fresh := r["manifest"].(manifest); !fresh && !bytes.Equal(jsonBytes(canonical), data) {
		return nil, invalid
	}
	status, err := p.api.post(p.path+"/transfers", r)
	if err != nil {
		if e, ok := err.(*failure); ok && e.code == "missing_local_lfs_bytes" {
			e.message = "Missing local LFS bytes. Restore the cache or cite a visible contribution that supplies the file."
		}
		return nil, err
	}
	if !uuid.MatchString(status.str("id")) {
		return nil, errors.New("Invalid transfer ID")
	}
	pending["transfer"] = status.str("id")
	delete(pending, "reservation")
	return status, p.save()
}

func (p *publication) prepareTransfer(g *gitRepo, files map[string]string) error {
	pending := p.state.obj("pending")
	if pending == nil || p.info.obj("filePolicy").str("digest") != policyDigest {
		return errors.New("Missing research snapshot")
	}
	m, err := makeManifest(p.info, files)
	if err != nil {
		return err
	}
	objects := m.objects()
	available := []string{}
	if !pending.has("transfer") && !pending.has("reservation") {
		for _, file := range objects {
			ok, err := g.localObject(file)
			if err != nil {
				return err
			}
			if ok {
				available = append(available, file.OID)
			}
		}
		records := p.controlFiles(files)
		pending["reservation"] = pending.pick("attempt", "generation", "key", "tip", "base").merge(object{"manifest": m, "filePolicy": p.info["filePolicy"], "files": records, "available": available})
		if err := p.save(); err != nil {
			return err
		}
	}
	path := p.path + "/transfers/"
	var status object
	if pending.has("transfer") {
		status, err = p.api.get(path + pending.str("transfer"))
	} else {
		status, err = p.recoverTransfer()
	}
	if err != nil {
		return err
	}
	id := pending.str("transfer")
	if !uuid.MatchString(id) || id != status.str("id") {
		return errors.New("Transfer identity changed")
	}
	path += id
	missing, err := stringList(status["missing"])
	if err != nil {
		return err
	}
	var needed []content
	for _, file := range objects {
		if slices.Contains(missing, file.OID) {
			needed = append(needed, file)
		}
	}
	if len(missing) != len(needed) {
		return errors.New("Unexpected upload request")
	}
	for _, file := range needed {
		if !slices.Contains(missing, file.OID) {
			continue
		}
		if !slices.Contains(available, file.OID) {
			ok, err := g.localObject(file)
			if err != nil {
				return err
			}
			if !ok {
				return errors.New("Missing or corrupt LFS object " + file.OID)
			}
		}
		if sendErr := g.uploadLFS(id, file); sendErr != nil {
			if _, ok := sendErr.(*failure); ok {
				return sendErr
			}
			// A concurrent uploader may have won the create-only PUT.
			status, err = p.api.get(path)
			if err != nil {
				return err
			}
			now, err := stringList(status["missing"])
			if err != nil || status.str("id") != id || slices.Contains(now, file.OID) {
				return sendErr
			}
			for _, oid := range now {
				if !slices.Contains(missing, oid) {
					return sendErr
				}
			}
			missing = now
		}
	}
	if status.str("state") == "uploading" {
		status, err = p.api.request("PATCH", path, object{"state": "complete"}, false)
		if err != nil {
			return err
		}
	}
	until := time.Now().Add(2 * time.Minute)
	for status.str("state") == "verifying" && time.Now().Before(until) {
		time.Sleep(2500 * time.Millisecond)
		status, err = p.api.get(path)
		if err != nil {
			return err
		}
	}
	if status.str("state") != "ready" || status.str("id") != id || status.list("missing") == nil || len(status.list("missing")) != 0 {
		return errors.New("Still verifying. Retry openswarm push after reconciliation.")
	}
	if tip, err := g.head(); err != nil || tip != pending.str("tip") {
		return errors.New("The guest tip changed during transfer")
	}
	return nil
}
