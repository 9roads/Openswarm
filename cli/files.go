package main

import (
	"errors"
	"maps"
	"regexp"
	"strings"
)

const (
	maxFiles   = 24
	maxText    = 128 * 1024
	maxRecord  = 16 * 1024
	maxLFS     = 512 * MiB
	maxObjects = 64
	attributes = "data/** filter=lfs diff=lfs merge=lfs -text\n"
)

var (
	validPart = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)
	reserved  = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)`)
)

func validPath(path string) bool {
	parts := strings.Split(path, "/")
	if len(path) > 240 || len(parts) > 5 {
		return false
	}
	for i, s := range parts {
		if i == len(parts)-1 && parts[0] == "research" && oneOf(s, "__main__.py", "__init__.py") {
			continue
		}
		if !validPart.MatchString(s) || strings.HasSuffix(s, ".") || reserved.MatchString(s) {
			return false
		}
	}
	return true
}

func helperCommand(script string, args ...string) []string {
	return append([]string{"/opt/openswarm/bin/python3", "-I", "-B", "/opt/openswarm/" + script + ".py"}, args...)
}

func (g *guest) recipe(info object, script string, args []string) ([]string, error) {
	if !strings.HasPrefix(script, "research/") || !strings.HasSuffix(script, ".py") || !validPath(script) {
		return nil, errors.New("Use openswarm run research/SCRIPT.py [ARG...]")
	}
	if len(jsonBytes(args)) > 32000 || strings.ContainsRune(strings.Join(args, ""), 0) {
		return nil, errors.New("Invalid or oversized research arguments")
	}
	if g.runtime == nil {
		return nil, errors.New("Effective guest resources are unavailable")
	}
	opts := object{"root": g.root, "home": g.home, "runtime": g.runtime, "script": script, "records": info["files"]}
	return append(helperCommand("runner", string(jsonBytes(opts))), args...), nil
}

func (g *guest) files(info object, in invocation, input []byte) (object, error) {
	fields := object{
		"root": g.root, "home": g.home, "records": info["files"],
		"limits": object{"files": maxFiles, "depth": 4, "path": 240, "text": maxText, "inline": MiB, "lfs": 4, "object": maxLFS, "record": maxRecord},
	}
	path := in.arg()
	switch in.command {
	case "ls":
		fields["path"] = coalesce(path, ".")
	case "read":
		fields["path"] = path
		fields.put("lines", in.flags["lines"])
	case "write", "edit":
		fields["path"] = path
		fields.put("expect", in.flags["expect"])
		if in.command == "write" {
			fields["parents"] = in.on("parents")
		}
	case "patch", "clean":
	default:
		return nil, errors.New("Unexpected file command")
	}
	if input != nil {
		fields["inputSha256"] = digest(input)
	}
	out, err := g.run(helperCommand("files", in.command, string(jsonBytes(fields))), guestOptions{input: input, max: 2 * MiB})
	if err != nil {
		return nil, err
	}
	result, err := parseObject(out)
	if err != nil {
		return nil, err
	}
	if in.command == "read" {
		text, ok := result["text"].(string)
		truncated, valid := result["truncated"].(bool)
		n := result.integer("bytes")
		if result.str("path") != path || !ok || !valid || !hash.MatchString(result.str("sha256")) || n < int64(len(text)) || !in.on("lines") && !truncated && (n != int64(len(text)) || digest([]byte(text)) != result.str("sha256")) {
			return nil, errors.New("Invalid guest file response")
		}
	}
	if in.command == "write" && (result.str("path") != path || result.integer("bytes") != int64(len(input)) || result.str("sha256") != digest(input)) {
		return nil, errors.New("Guest write did not confirm the requested file. Read it again.")
	}
	return result, nil
}

// A read records the version seen in this attempt, never in a peer checkout.
// Recheck it in the guest under the file lock, including for a unique edit.
func (g *gitRepo) worktreeFile(in invocation, input []byte) (object, error) {
	if g.file == "" || !oneOf(in.command, "read", "write", "edit") {
		return g.guest.files(g.info, in, input)
	}
	version := g.file + ".read-" + digest([]byte(in.arg()))
	if in.on("replace") || in.command == "edit" && !in.on("expect") {
		var seen string
		if readState(version, &seen) != nil || !hash.MatchString(seen) {
			return nil, errors.New("Read the entire file in this attempt before replacing or editing it")
		}
		in.flags = maps.Clone(in.flags)
		in.flags["expect"] = seen
	}
	if in.command == "write" && in.arg() == "inputs.json" && g.info.str("slug") == "beyond-neptune" {
		var err error
		input, err = g.inputRecipe(input)
		if err != nil {
			return nil, err
		}
	}
	result, err := g.guest.files(g.info, in, input)
	if err == nil && in.command == "read" && !in.on("lines") && !result.flag("truncated") {
		err = save(version, result.str("sha256"))
	}
	return result, err
}

// Only the guest reads unpublished bytes. The local path never enters the record.
func (g *gitRepo) localInput(path string) (*content, error) {
	if !strings.HasPrefix(path, "scratch/") || !validPath(path) {
		return nil, errors.New("Use a regular file under scratch/ in this attempt")
	}
	measured, err := (transfer{g.guest, path, "file"}).probe("")
	if err != nil {
		return nil, err
	}
	if measured == nil {
		return nil, errors.New("Input file missing from scratch/")
	}
	return measured, nil
}

func (g *gitRepo) inputRecipe(input []byte) ([]byte, error) {
	if len(input) > maxRecord {
		return nil, tooLarge
	}
	recipe, err := parseObject(input)
	if err != nil || len(recipe.list("inputs")) < 1 || len(recipe.list("inputs")) > 8 {
		return nil, errors.New("Use an inputs.json object with one to eight inputs")
	}
	changed := false
	for _, v := range recipe.list("inputs") {
		row := asObject(v)
		if !row.has("localPath") {
			continue
		}
		if row.has("share") || row.has("bytes") || row.has("sha256") {
			return nil, errors.New("Use localPath alone for file identity. For shared files use share.path instead")
		}
		measured, err := g.localInput(row.str("localPath"))
		if err != nil {
			return nil, err
		}
		row["bytes"], row["sha256"] = measured.Size, measured.OID
		delete(row, "localPath")
		changed = true
	}
	if !changed {
		return input, nil
	}
	return append(jsonBytes(recipe), '\n'), nil
}

func (g *gitRepo) checkInput(base, id, path string) (object, error) {
	if g.info.str("slug") != "beyond-neptune" {
		return nil, errors.New("Expected Beyond Neptune inputs.json")
	}
	if !oid.MatchString(base) {
		return nil, errors.New("Start from a published contribution to check its inputs")
	}
	// Verify against the original Git tree even if a script changed the working copy.
	saved, err := g.snapshot(base)
	if err != nil {
		return nil, err
	}
	recipe, err := parseObject([]byte(saved.Files["inputs.json"]))
	if err != nil {
		return nil, errors.New("Missing or invalid inputs.json in the base contribution")
	}
	var match object
	for _, v := range recipe.list("inputs") {
		row := asObject(v)
		if row.str("id") != id {
			continue
		}
		if match != nil {
			return nil, errors.New("Ambiguous input ID")
		}
		match = row
	}
	if match == nil {
		return nil, errors.New("Unknown input ID")
	}
	if match.has("share") {
		return nil, errors.New("Use lfs pull to retrieve and verify a shared file")
	}
	measured, err := g.localInput(path)
	if err != nil {
		return nil, err
	}
	if measured.OID != match.str("sha256") || measured.Size != match.integer("bytes") {
		return nil, errors.New("File differs from the recorded input")
	}
	return object{"id": id, "matches": true, "bytes": measured.Size}, nil
}
