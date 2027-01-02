package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func testContent(data string) content { return content{digest([]byte(data)), int64(len(data))} }

func TestVerifiedDownloadRefusesAnyExtraByte(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Uses the POSIX stock Git and Python guest fixture on macOS and Linux")
	}
	r := newTestRig(t)
	disk := r.join(t)
	guest := must(r.vm.open("wake")).guest("", "")
	src := transfer{guest, "scratch/image.fits", "file"}
	dir := testPath(disk.path(), guest.root)
	const old = "private"
	const body = "verified bytes"
	putText(t, dir, src.name, old)
	original := testContent(old)
	file := testContent(body)
	if got := must(src.probe("")); got == nil || *got != original {
		t.Fatal(got)
	}
	for _, data := range []string{body + "!", body + "more", body[:len(body)-1], strings.Repeat("x", len(body))} {
		err := src.receive(file, strings.NewReader(data), original.OID)
		if err == nil || isUnknown(err) {
			t.Fatalf("invalid download should fail before confirmation: %v", err)
		}
		if got := must(src.probe("")); got == nil || *got != original {
			t.Fatal("overwrote a draft before confirmation", data)
		}
	}
	check(t, src.receive(file, strings.NewReader(body), original.OID))
	if got := must(src.probe("")); got == nil || *got != file {
		t.Fatal("verified file missing")
	}
	if src.receive(original, strings.NewReader(old), original.OID) == nil {
		t.Fatal("overwrote a changed destination")
	}
	var sent bytes.Buffer
	check(t, src.chunks(file, func(_ int64, data []byte) error { _, err := sent.Write(data); return err }))
	if sent.String() != body {
		t.Error("wrong bytes sent")
	}
	bad := file
	bad.OID = digest([]byte(old))
	err := src.chunks(bad, func(_ int64, _ []byte) error { t.Fatal("sent final frame with a changed digest"); return nil })
	refuses(t, err, "changed")
}

func TestDownloadCapacityBeforeRequest(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("storage was contacted") }))
	defer server.Close()
	full := errors.New("host disk full")
	src := transfer{&guest{disk: func(int64) error { return full }}, "scratch/result", "file"}
	if !errors.Is(src.download(server.URL, testContent("x"), ""), full) {
		t.Fatal("expected capacity rejection")
	}
}

func TestStorageDestinations(t *testing.T) {
	id := newID()
	const origin = "https://storage.googleapis.com"
	info := object{"slug": "sky", "storage": object{"origin": origin, "bucket": "sky-files"}}
	g := gitRepo{api: &client{origin: "https://missions.invalid"}, info: info}
	download := origin + "/sky-files/protected/sky/" + id + "?generation=17"
	upload := origin + "/sky-files/staging/sky/" + id + "?X-Goog-Algorithm=GOOG4-RSA-SHA256"
	session := origin + "/upload/storage/v1/b/sky-files/o?name=staging%2Fsky%2F" + id + "&uploadType=resumable&upload_id=opaque"
	for kind, raw := range map[string]string{"session": session, "download": download, "upload": upload} {
		if got := must(g.storageURL(kind, raw, id)); got != raw {
			t.Error(got)
		}
		for _, bad := range []string{
			raw + "#anchor", strings.Replace(raw, origin, origin+".invalid", 1), strings.Replace(raw, "https://", "https://name@", 1),
			strings.Replace(raw, "sky-files", "somewhere", 1), strings.Replace(raw, id, "../"+id, 1), strings.Replace(raw, "sky/", "elsewhere/", 1) + "#",
		} {
			if _, err := g.storageURL(kind, bad, id); err == nil {
				t.Error("accepted", bad)
			}
		}
	}
	for _, raw := range []string{download + "&generation=18", strings.Replace(download, "17", "0", 1) + "&generation=0", strings.Replace(download, id, newID(), 1), strings.Replace(download, "protected/sky", "protected/other", 1), strings.Split(download, "?")[0]} {
		if _, err := g.storageURL("download", raw, id); err == nil {
			t.Error(raw)
		}
	}
	for _, suffix := range []string{"&uploadType=resumable", "&name=same", "&upload_id=second"} {
		if _, err := g.storageURL("session", session+suffix, id); err == nil {
			t.Error(suffix)
		}
	}
	_, err := g.storageURL("upload", upload+"&X-Goog-Algorithm=GOOG4-RSA-SHA256", id)
	refuses(t, err, "upload url")
	info.obj("storage")["origin"] = "https://storage.invalid"
	_, err = g.storageURL("download", strings.Replace(download, origin, "https://storage.invalid", 1), id)
	refuses(t, err, "endpoint")
}

func TestResumableUploadAcknowledgment(t *testing.T) {
	for _, tc := range []struct {
		ranges []string
		want   int64
	}{{nil, 0}, {[]string{"bytes=0-5"}, 6}, {[]string{"bytes=1-7"}, -1}, {[]string{"bytes=0-9"}, -1}, {[]string{"bytes=0-2", "bytes=0-3"}, -1}} {
		h := http.Header{"Range": tc.ranges}
		v, err := acknowledged(&http.Response{StatusCode: 308, Header: h}, 9)
		if tc.want < 0 && err == nil || tc.want >= 0 && (err != nil || v != tc.want) {
			t.Error(tc, v, err)
		}
	}
	_, err := acknowledged(&http.Response{StatusCode: 308, Header: http.Header{"Location": {"https://elsewhere.invalid"}}}, 9)
	refuses(t, err, "unexpected")
}

func TestArtifactRetryKeepsOnlyUnresolvedReservation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Uses the POSIX stock Git and Python guest fixture on macOS and Linux")
	}
	for _, tc := range []struct {
		phase, code string
		status      int
		keep        bool
	}{
		{"reserve", "reservation_closed", 409, false}, {"reserve", "request_failed", 503, true}, {"reserve", "rate_limited", 429, true},
		{"complete", "verification_failed", 422, false}, {"complete", "wrong_artifact_size", 422, false}, {"complete", "unknown_artifact", 404, false},
		{"complete", "request_failed", 503, true}, {"complete", "rate_limited", 429, true}, {"complete", "unrecognized", 422, true},
	} {
		t.Run(tc.phase+"-"+tc.code, func(t *testing.T) {
			r := newTestRig(t)
			disk := r.join(t)
			s := testAttempt(t, r.p)
			r.attempt = s.str("id")
			p := must(r.publication(r.p, s))
			g := r.git(must(r.vm.open("wake")), r.attempt, "")
			g.info["storage"] = object{"origin": r.api.origin, "bucket": "sky-files"}
			a := artifacts{pub: p, git: g}
			src := transfer{g.guest, "scratch/image.fits", "file"}
			const body = "data"
			file := testContent(body)
			putText(t, testPath(disk.path(), g.guest.root), src.name, body)
			id := newID()
			state := filepath.Join(g.common, "upload-"+digest([]byte(g.file+":"+file.OID)))
			path := "/upload/storage/v1/b/sky-files/o"
			raw := r.api.origin + path + "?name=staging%2Fsample%2F" + id + "&uploadType=resumable&upload_id=opaque"
			var reservations, uploads, completions atomic.Int32
			keys := make(chan string, 2)
			fail := func(w http.ResponseWriter) {
				w.WriteHeader(tc.status)
				_, _ = w.Write(jsonBytes(object{"error": tc.code}))
			}
			r.handle("/artifacts", func(w http.ResponseWriter, q *http.Request) {
				fields := must(parseObject(must(io.ReadAll(q.Body))))
				keys <- fields.str("key")
				if reservations.Add(1) == 1 && tc.phase == "reserve" {
					fail(w)
					return
				}
				_, _ = w.Write(jsonBytes(object{"id": id, "url": raw}))
			})
			r.mux.HandleFunc(path, func(w http.ResponseWriter, q *http.Request) {
				uploads.Add(1)
				if q.Method != "PUT" || q.Header.Get("Authorization") != "" || q.Header.Get("Content-Range") != "bytes 0-3/4" || string(must(io.ReadAll(q.Body))) != body {
					t.Error("unexpected storage request")
				}
				w.WriteHeader(200)
			})
			r.handle("/artifacts/"+id+"/complete", func(w http.ResponseWriter, _ *http.Request) {
				if completions.Add(1) == 1 && tc.phase == "complete" {
					fail(w)
					return
				}
				_, _ = w.Write(jsonBytes(object{"v": 1, "artifact": id, "sha256": file.OID, "size": file.Size, "mediaType": artifactMedia, "private": "unused"}))
			})
			if _, err := a.upload(src, file); err == nil || exists(state) != tc.keep {
				t.Fatalf("bad journal persistence after failure: %v", err)
			}
			ptr := must(a.upload(src, file))
			if ptr.record.has("private") || ptr.record.str("artifact") != id {
				t.Fatal(ptr.record)
			}
			if tc.phase == "complete" && tc.keep {
				if uploads.Load() != 1 || reservations.Load() != 1 {
					t.Error("retried bytes that storage acknowledged")
				}
			} else {
				if reservations.Load() != 2 {
					t.Fatal("expected two reservation calls")
				}
				first, second := <-keys, <-keys
				if !uuid.MatchString(first) || (first == second) != tc.keep {
					t.Error("wrong reservation key")
				}
			}
		})
	}
}

func TestResearchManifestAndReservation(t *testing.T) {
	r := newTestRig(t)
	p := r.pending(t, true)
	req := p.state.obj("pending")
	r.info["files"] = []any{"swarm.json"}
	r.info["filePolicy"] = object{"version": 1, "digest": policyDigest}
	file := testContent("pixels")
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", file.OID, file.Size)
	files := map[string]string{".gitattributes": attributes, "swarm.json": "{}", "research/__init__.py": "", "data/frame.fits": pointer, "data/alias.fits": pointer}
	m := must(makeManifest(r.info, files))
	if len(m.objects()) != 1 || m.objects()[0] != file {
		t.Fatal("same object duplicated")
	}
	records := object{"swarm.json": "{}"}
	check(t, m.validate(r.info, records))
	req["reservation"] = req.pick("attempt", "base", "generation", "key", "tip").merge(object{"manifest": m, "filePolicy": r.info["filePolicy"], "files": records, "available": []string{file.OID}})
	check(t, p.save())
	for _, what := range []string{"key", "tip", "base", "attempt", "generation", "manifest", "files", "filePolicy"} {
		p.state = p.saved()
		changed := p.state.obj("pending").obj("reservation")
		if what == "manifest" {
			asObject(changed.list("manifest")[0])["extra"] = true
		} else {
			changed[what] = "changed"
		}
		_, err := p.recoverTransfer()
		refuses(t, err, "reservation changed")
	}
	p.state = p.saved()
	id := newID()
	r.reply("/transfers", 200, object{"id": id})
	must(p.recoverTransfer())
	saved := p.saved().obj("pending")
	if saved.str("transfer") != id || saved.has("reservation") {
		t.Error(saved)
	}
	for _, name := range []string{"../outside", "research/nul.txt", "research/.git/config", "DATA/file", "Research/test", "research/a/b/c/d/e", "data/private", "extra.json", "swarm.json/child"} {
		files[name] = "text"
		if _, err := makeManifest(r.info, files); err == nil {
			t.Error("accepted unsafe path", name)
		}
		delete(files, name)
	}
	for _, s := range []string{"version https://git-lfs.github.com/spec/v1\n", "\u00a0version https://hawser.github.com/test", "unsafe\x00text"} {
		if _, err := describe("research/test", s); err == nil {
			t.Error("unsafe text")
		}
	}
}

func TestSecretsMatchCoordinator(t *testing.T) {
	for _, s := range []string{"api_key=placeholder", "ACCESS-TOKEN\u00a0:\n\"illustration\"", "password=🔑🔑🔑🔑", "-----BEGIN PRIVATE KEY-----", "éghp_" + strings.Repeat("a", 24), "token=none password: 12345678"} {
		if !containsSecret(s) {
			t.Error("missed credential pattern")
		}
	}
	for _, s := range []string{"password=🔑🔑🔑", "api_key=x", "a measurement"} {
		if containsSecret(s) {
			t.Error("unexpected credential pattern")
		}
	}
	for _, s := range []string{`{"password":"short"}`, `{"source":"bearer\u00a0private"}`, `{"test":{"token":"unknown"}}`, `{"test":"https://private@example.invalid"}`} {
		if validMetadata(must(parseObject([]byte(s)))) {
			t.Error(s)
		}
	}
	if !validMetadata(must(parseObject([]byte(`{"measurements":[null,true,1.5],"color":"blue"}`)))) {
		t.Fatal("valid metadata rejected")
	}
}

func TestGuestBatchDigests(t *testing.T) {
	for _, kind := range []string{"commit", "tree", "blob"} {
		id := gitID(kind, []byte("original"))
		raw := fmt.Sprintf("%s %s 8\nmodified\n", id, kind)
		r := newTestRig(t)
		r.join(t)
		g := r.git(must(r.vm.open("wake")), "", "")
		g.guest.start = func(context.Context, []string, guestOptions) (*job, error) { return outputJob([]byte(raw)), nil }
		_, err := g.objects(kind, []string{id}, 1024)
		refuses(t, err, "digest mismatch")
	}
}

func TestStorageCapacityUsesNoExtraHostFiles(t *testing.T) {
	dir := privateTemp(t)
	free := must(checkDisk(dir, 0))
	_, err := checkDisk(dir, free*MiB)
	refuses(t, err, "free at least")
	if len(must(os.ReadDir(dir))) != 0 {
		t.Fatal("unexpected staging file")
	}
}
