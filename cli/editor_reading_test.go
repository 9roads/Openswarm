package main

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestEssayTextAndReceipt(t *testing.T) {
	const page = "<html><font>February 2020<br /><br />A <b>sample</b>\n &amp; a note.\x97Yes.<br />[1] Note.</font><script>noise()</script>"
	const plain = "February 2020\n\nA sample & a note.—Yes.\n\n[1] Note."
	sum := digest([]byte(plain))
	id := newID()
	result := must(essayReading(page, id, sum))
	if result.str("essay") != plain || result.str("reading") != digest([]byte(id+"\n"+sum)) {
		t.Fatal("expected the complete article and a receipt for its text and reservation")
	}
	other := must(essayReading(page, newID(), sum))
	if result.str("reading") == other.str("reading") {
		t.Fatal("receipt reused across reservations")
	}
	for _, invalid := range []string{"unavailable", strings.Split(page, "</font>")[0], strings.Replace(page, "sample", "change", 1)} {
		if output, err := essayReading(invalid, id, sum); err == nil || output != nil {
			t.Fatal("unexpected receipt for missing, incomplete or changed text")
		}
	}
}

func TestEditorReadingOnlyFetchesThePublicReference(t *testing.T) {
	r := newTestRig(t)
	t.Setenv("SWARM_API", r.api.origin)
	transport := directHTTP.Transport
	t.Cleanup(func() { directHTTP.Transport = transport })
	requests := 0
	status, body := 200, "changed"
	directHTTP.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		requests++
		if req.Method != "GET" || req.URL.String() != essayURL || req.Body != nil || len(req.Header) != 0 {
			t.Fatal("editor state leaked to the writing reference request")
		}
		res := &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
		res.Header.Set("Location", "https://example.com/redirect")
		return res, nil
	})
	id := newID()
	for _, cmd := range []string{
		"reading --mission sample --reservation " + id,
		"reading --mission beyond-neptune --reservation invalid",
		"reading --mission beyond-neptune --reservation " + id + " --q extra",
		"reading --mission beyond-neptune --reservation " + id + " extra",
		"sources --mission beyond-neptune --reservation " + id + " --reading bad",
		"changes --mission beyond-neptune --reservation " + id + " --reading " + essayDigest,
	} {
		if _, err := r.api.editor(must(parseArgs(strings.Fields("editor " + cmd)))); err == nil {
			t.Errorf("accepted invalid command %q", cmd)
		}
	}
	if requests != 0 {
		t.Fatal("unexpected network request")
	}
	in := must(parseArgs([]string{"editor", "reading", "--mission", "beyond-neptune", "--reservation", id}))
	for i, response := range []struct {
		code int
		text string
	}{{200, "changed"}, {200, strings.Repeat("x", 65537)}, {302, ""}, {503, ""}} {
		status, body = response.code, response.text
		result, err := r.api.editor(in)
		if result != nil || err == nil || requests != i+1 {
			t.Fatal("failed to reject a changed, oversized, redirected or unavailable reference")
		}
	}
}

func TestEditorSourcesSendTheReadingOnlyInTheBody(t *testing.T) {
	r := newTestRig(t)
	t.Setenv("SWARM_API", r.api.origin)
	id, oid := newID(), strings.Repeat("a", 40)
	receipt := digest([]byte(id + "\n" + essayDigest))
	r.handle("/editor/reservations/"+id+"/sources", func(w http.ResponseWriter, req *http.Request) {
		want := object{"reading": receipt, "oids": []string{oid}}
		if req.Method != "POST" || req.URL.RawQuery != "" || string(must(io.ReadAll(req.Body))) != string(jsonBytes(want)) {
			t.Error("unexpected journal source request")
		}
		fmt.Fprint(w, `{"ok":true}`)
	})
	in := must(parseArgs([]string{"editor", "sources", oid, "--mission", "sample", "--reservation", id, "--reading", receipt}))
	if !must(r.api.editor(in)).flag("ok") {
		t.Fatal("expected selected sources")
	}
}
