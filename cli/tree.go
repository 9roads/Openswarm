package main

import (
	"bytes"
	"crypto/sha1" // Git's object identifier in this repository format.
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	secret        = regexp.MustCompile(`(?i)-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[A-Z\d]{16}|AQ\.[\w-]{32,}|AIza[\w-]{35}|gh[pousr]_[\w]{24,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|oat_[\w-]{10,})`)
	assigned      = regexp.MustCompile(`(?i)(?:password|api[_-]?key|access[_-]?token)["']?[\s\v\p{Z}\x{feff}]*[:=][\s\v\p{Z}\x{feff}]*["']?([^\s\v\p{Z}\x{feff}"']+)`)
	recordPath    = regexp.MustCompile(`^[a-z]+\.json$`)
	instructions  = regexp.MustCompile(`(?i)(^|/)(AGENTS(\.override)?|CLAUDE(\.local)?)\.md$`)
	pointerHeader = regexp.MustCompile(`^[\s\v\p{Z}\x{feff}]*version https?://(git-lfs\.github\.com|hawser\.github\.com)/`)
	pointer       = regexp.MustCompile(`^version https://git-lfs\.github\.com/spec/v1\noid sha256:([a-f0-9]{64})\nsize ([1-9][0-9]{0,8})\n$`)
	invalidTree   = errors.New("Invalid research tree, paths, limits or .gitattributes")
	tooLarge      = errors.New("Record too large. Use artifact add or push --externalize where allowed.")
)

// Match the coordinator's JavaScript whitespace and UTF-16 length rules.
// A non-BMP character consumes two code units in a password or token.
func containsSecret(text string) bool {
	if secret.MatchString(text) {
		return true
	}
	for _, match := range assigned.FindAllStringSubmatch(text, -1) {
		length := 0
		for _, r := range match[1] {
			length++
			if r > 0xffff {
				length++
			}
			if length >= 8 {
				return true
			}
		}
	}
	return false
}

type content struct {
	OID  string `json:"oid"`
	Size int64  `json:"size"`
}

func (c content) valid() bool { return hash.MatchString(c.OID) && c.Size > 0 && c.Size <= maxLFS }

type entry struct {
	Path   string   `json:"path"`
	Mode   string   `json:"mode"`
	Blob   string   `json:"blob"`
	SHA256 string   `json:"sha256"`
	Bytes  int      `json:"bytes"`
	LFS    *content `json:"lfs,omitempty"`
}

type manifest []entry

func (m manifest) objects() []content {
	var objects []content
	seen := map[string]bool{}
	for _, e := range m {
		if e.LFS != nil && !seen[e.LFS.OID] {
			objects = append(objects, *e.LFS)
			seen[e.LFS.OID] = true
		}
	}
	return objects
}

func gitID(kind string, b []byte) string {
	h := sha1.New()
	fmt.Fprintf(h, "%s %d\x00", kind, len(b))
	h.Write(b)
	return hex.EncodeToString(h.Sum(nil))
}

func describe(name, text string) (entry, error) {
	data := []byte(text)
	e := entry{Path: name, Mode: "100644", Blob: gitID("blob", data), SHA256: digest(data), Bytes: len(data)}
	if strings.HasPrefix(name, "data/") {
		m := pointer.FindStringSubmatch(text)
		if m == nil {
			return e, errors.New("Invalid LFS pointer")
		}
		size, _ := strconv.ParseInt(m[2], 10, 64)
		e.LFS = &content{OID: m[1], Size: size}
		if !e.LFS.valid() {
			return e, errors.New("Invalid LFS pointer")
		}
	} else if !utf8.ValidString(text) || strings.IndexFunc(text, func(r rune) bool { return r != '\t' && r != '\n' && r != '\r' && unicode.IsControl(r) }) != -1 || containsSecret(text) || pointerHeader.MatchString(text) {
		return e, errors.New("Unsafe research text")
	}
	return e, nil
}

// The preflight and replay validators share one byte-sorted tree contract.
// A reservation keeps only control records, so recompute those and every LFS pointer.
func (m manifest) validate(info object, records object) error {
	allowed, err := stringList(info["files"])
	if err != nil {
		return invalidTree
	}
	if len(m) == 0 || len(m) > maxFiles {
		return invalidTree
	}
	names := map[string]string{}
	files := map[string]bool{}
	sizes := map[string]int64{}
	total, pointers, control := 0, 0, 0
	prev := ""
	for _, e := range m {
		name := e.Path
		if name <= prev || e.Mode != "100644" || !oid.MatchString(e.Blob) || !hash.MatchString(e.SHA256) || e.Bytes < 0 || e.Bytes > maxText || containsSecret(name) {
			return invalidTree
		}
		prev = name
		total += e.Bytes
		if total > MiB {
			return invalidTree
		}
		var check string
		switch {
		case name == ".gitattributes":
			check = attributes
		default:
			if !validPath(name) {
				return invalidTree
			}
			parts := strings.Split(name, "/")
			for i := range parts {
				path := strings.Join(parts[:i+1], "/")
				key := strings.ToLower(path)
				if files[path] || names[key] != "" && names[key] != path {
					return invalidTree
				}
				names[key] = path
			}
			if len(parts) == 1 {
				if !oneOf(name, allowed...) || e.Bytes < 2 || e.Bytes > maxRecord {
					return invalidTree
				}
				control++
				if records != nil {
					check = records.str(name)
					if check == "" {
						return invalidTree
					}
				}
			} else if !oneOf(parts[0], "research", "data") {
				return invalidTree
			}
		}
		files[name] = true
		if strings.HasPrefix(name, "data/") {
			pointers++
			p := e.LFS
			if p == nil || pointers > 4 || !p.valid() || sizes[p.OID] != 0 && sizes[p.OID] != p.Size {
				return invalidTree
			}
			sizes[p.OID] = p.Size
			check = fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", p.OID, p.Size)
		} else if e.LFS != nil {
			return invalidTree
		}
		if check != "" {
			expected, err := describe(name, check)
			if err != nil || !bytes.Equal(jsonBytes(expected), jsonBytes(e)) {
				return invalidTree
			}
		}
	}
	if len(names)+3 > maxObjects || !files["swarm.json"] || !files[".gitattributes"] || records != nil && control != len(records) {
		return invalidTree
	}
	return nil
}

func makeManifest(info object, files map[string]string) (manifest, error) {
	names := make([]string, 0, len(files))
	for k := range files {
		names = append(names, k)
	}
	sort.Strings(names)
	var tree manifest
	for _, path := range names {
		row, err := describe(path, files[path])
		if err != nil {
			return nil, &recordError{path, err}
		}
		tree = append(tree, row)
	}
	return tree, tree.validate(info, nil)
}

func (g *gitRepo) objects(kind string, ids []string, limit int) ([][]byte, error) {
	if len(ids) == 0 || len(ids) > maxObjects {
		return nil, errors.New("Invalid Git object")
	}
	for _, id := range ids {
		if !oid.MatchString(id) {
			return nil, errors.New("Invalid Git object")
		}
	}
	raw, err := g.git([]string{"cat-file", "--batch", "--buffer"}, guestOptions{cwd: repo, input: []byte(strings.Join(ids, "\n") + "\n"), max: limit + len(ids)*80})
	if err != nil {
		return nil, err
	}
	var contents [][]byte
	for _, id := range ids {
		pos := bytes.IndexByte(raw, '\n')
		if pos < 0 || pos > 78 {
			return nil, errors.New("Missing Git object")
		}
		size, ok := strings.CutPrefix(string(raw[:pos]), id+" "+kind+" ")
		n, err := strconv.Atoi(size)
		if !ok || err != nil || n < 0 || n > limit || strconv.Itoa(n) != size {
			return nil, errors.New("Unexpected Git object type or size")
		}
		raw = raw[pos+1:]
		if len(raw) <= n || raw[n] != '\n' || gitID(kind, raw[:n]) != id {
			return nil, errors.New("Git object digest mismatch")
		}
		contents = append(contents, raw[:n])
		raw = raw[n+1:]
	}
	if len(raw) > 0 {
		return nil, errors.New("Unexpected Git objects")
	}
	return contents, nil
}

func (g *gitRepo) commit(tip string) (string, string, error) {
	b, err := g.objects("commit", []string{tip}, maxRecord)
	if err != nil {
		return "", "", err
	}
	text := string(b[0])
	line, _, ok := strings.Cut(text, "\n")
	root, has := strings.CutPrefix(line, "tree ")
	if !ok || !has || !oid.MatchString(root) || !utf8.ValidString(text) || containsSecret(text) {
		return "", "", errors.New("Invalid commit or potential secret")
	}
	return text, root, nil
}

type treeEntry struct{ path, id string }

func ids(entries []treeEntry) []string {
	a := make([]string, len(entries))
	for i, e := range entries {
		a[i] = e.id
	}
	return a
}

func (g *gitRepo) entries(root string, research bool) ([]treeEntry, error) {
	var files []treeEntry
	dirs := []treeEntry{{"", root}}
	count := 2
	for len(dirs) > 0 {
		level := dirs
		dirs = nil
		trees, err := g.objects("tree", ids(level), 32768)
		if err != nil {
			return nil, err
		}
		for i, data := range trees {
			if len(data) == 0 {
				return nil, errors.New("Empty tree")
			}
			previous := ""
			seen := map[string]bool{}
			for len(data) > 0 {
				n := bytes.IndexByte(data, 0)
				count++
				if n < 0 || n+21 > len(data) || count > maxObjects {
					return nil, errors.New("Invalid or oversized Git tree")
				}
				mode, name, ok := strings.Cut(string(data[:n]), " ")
				if !ok || name == "" || strings.Contains(name, "/") || !utf8.ValidString(name) || !oneOf(mode, "40000", "100644") {
					return nil, errors.New("Expected directories and non-executable regular files only")
				}
				path := level[i].path + name
				if len(path) > 240 || strings.Count(path, "/") > 4 || name == "." || name == ".." || strings.EqualFold(name, ".git") {
					return nil, errors.New("Invalid snapshot path")
				}
				id := hex.EncodeToString(data[n+1 : n+21])
				data = data[n+21:]
				order := name
				if mode == "40000" {
					if !research {
						return nil, errors.New("Unexpected directory")
					}
					order += "/"
					dirs = append(dirs, treeEntry{path + "/", id})
				} else {
					if len(files) >= maxFiles {
						return nil, errors.New("Duplicate or excess files")
					}
					files = append(files, treeEntry{path, id})
				}
				if order <= previous || seen[name] {
					return nil, errors.New("Noncanonical Git tree")
				}
				previous = order
				seen[name] = true
			}
		}
	}
	return files, nil
}

func (g *gitRepo) blobSizes(entries []treeEntry, allowed []string) error {
	b, err := g.git([]string{"cat-file", "--batch-check", "--buffer"}, guestOptions{cwd: repo, input: []byte(strings.Join(ids(entries), "\n") + "\n"), max: len(entries) * 80})
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
	if len(lines) != len(entries) {
		return errors.New("Missing Git blob metadata")
	}
	total := 0
	for i, e := range entries {
		size, ok := strings.CutPrefix(lines[i], e.id+" blob ")
		n, err := strconv.Atoi(size)
		if !ok || err != nil || n < 0 || strconv.Itoa(n) != size {
			return errors.New("Unexpected Git blob metadata")
		}
		if oneOf(e.path, allowed...) && n > maxRecord {
			return &recordError{e.path, tooLarge}
		}
		total += n
		if n > maxText || total > MiB {
			return &recordError{e.path, errors.New("Oversized research files. Use Git LFS in data/.")}
		}
	}
	return nil
}

type snapshot struct {
	Commit string            `json:"commit"`
	Files  map[string]string `json:"files"`
}

func (g *gitRepo) snapshot(tip string) (snapshot, error) {
	var s snapshot
	commit, tree, err := g.commit(tip)
	if err != nil {
		return s, err
	}
	research := g.info["filePolicy"] != nil
	entries, err := g.entries(tree, research)
	if err != nil {
		return s, err
	}
	return g.readSnapshot(commit, entries)
}

func (g *gitRepo) readSnapshot(commit string, entries []treeEntry) (snapshot, error) {
	var s snapshot
	allowed, err := stringList(g.info["files"])
	if err != nil {
		return s, err
	}
	research := g.info["filePolicy"] != nil
	for _, e := range entries {
		if instructions.MatchString(e.path) {
			return s, &recordError{e.path, errors.New("Research cannot supply agent instructions")}
		}
		if !research && (!recordPath.MatchString(e.path) || !oneOf(e.path, allowed...)) {
			return s, &recordError{e.path, errors.New("Unexpected mission record")}
		}
	}
	if err := g.blobSizes(entries, allowed); err != nil {
		return s, err
	}
	blobs, err := g.objects("blob", ids(entries), MiB)
	if err != nil {
		return s, err
	}
	files := map[string]string{}
	for i, e := range entries {
		data := blobs[i]
		record := oneOf(e.path, allowed...)
		if record && len(data) > maxRecord || len(data) > maxText {
			return s, &recordError{e.path, tooLarge}
		}
		if !utf8.Valid(data) || containsSecret(string(data)) {
			return s, &recordError{e.path, errors.New("Invalid text or potential secret")}
		}
		if record {
			if err := decode(data, new(any)); err != nil {
				return s, &recordError{e.path, err}
			}
		}
		files[e.path] = string(data)
	}
	if research {
		if files[".gitattributes"] != attributes {
			return s, &recordError{".gitattributes", errors.New("Stage the original .gitattributes unchanged")}
		}
		m, err := makeManifest(g.info, files)
		if err != nil {
			return s, err
		}
		if len(m.objects()) > 0 {
			if _, err := g.guest.run([]string{"/usr/bin/git-lfs", "version"}, guestOptions{cwd: repo}); err != nil {
				return s, errors.New("Guest Git LFS unavailable. Check openswarm doctor before retrying.")
			}
		}
	}
	return snapshot{commit, files}, nil
}
