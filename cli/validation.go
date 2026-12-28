package main

import (
	"errors"
	"strings"
)

// Read immutable blob IDs from the index. Never stage untracked work, write
// a tree, execute a research script, or copy research and scratch bytes out.
func (g *gitRepo) staged() (snapshot, error) {
	index, err := g.runWith(guestOptions{max: maxFiles * 320}, "ls-files", "--stage", "-z")
	if err != nil {
		return snapshot{}, err
	}
	var entries []treeEntry
	hasReport := false
	for index != "" {
		line, rest, ok := strings.Cut(index, "\x00")
		header, path, tab := strings.Cut(line, "\t")
		fields := strings.Split(header, " ")
		if !ok || !tab || len(entries) >= maxFiles || len(fields) != 3 || fields[0] != "100644" || fields[2] != "0" || !oid.MatchString(fields[1]) || path != ".gitattributes" && !validPath(path) {
			return snapshot{}, invalidTree
		}
		hasReport = hasReport || path == "swarm.json"
		entries = append(entries, treeEntry{path, fields[1]})
		index = rest
	}
	if !hasReport {
		return snapshot{}, &recordError{"swarm.json", errors.New("Stage swarm.json and the intended research files with git add before validating")}
	}
	return g.readSnapshot("", entries)
}

type recordError struct {
	file string
	error
}

func (e *recordError) Unwrap() error { return e.error }

func (p *publication) controlFiles(files map[string]string) object {
	records := object{}
	for _, value := range p.info.list("files") {
		if name, ok := value.(string); ok {
			if text, ok := files[name]; ok {
				records[name] = text
			}
		}
	}
	return records
}

func (p *publication) validate(g *gitRepo) (object, error) {
	s, err := g.staged()
	if err != nil {
		var record *recordError
		if errors.As(err, &record) || errors.Is(err, invalidTree) || errors.Is(err, tooLarge) {
			issue := object{"code": "invalid_snapshot", "message": err.Error()}
			if record != nil && !containsSecret(record.file) {
				issue["file"] = record.file
			}
			return object{"valid": false, "snapshot": "staged", "errors": []any{issue}}, nil
		}
		return nil, err
	}
	request := p.state.pick("generation", "base")
	request["files"] = p.controlFiles(s.Files)
	if policy := p.info["filePolicy"]; policy != nil {
		tree, err := makeManifest(p.info, s.Files)
		if err != nil {
			return nil, err
		}
		request["manifest"], request["filePolicy"] = tree, policy
	}
	out, err := p.api.post(p.path+"/attempts/"+p.state.str("id")+"/validations", request)
	if err != nil {
		return nil, err
	}
	valid, ok := out["valid"].(bool)
	if !ok || out.list("errors") == nil || valid != (len(out.list("errors")) == 0) {
		return nil, errors.New("Unexpected validation response")
	}
	out["snapshot"] = "staged"
	return out, nil
}
