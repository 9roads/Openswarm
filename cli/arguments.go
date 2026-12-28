package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"unicode/utf16"
)

type invocation struct {
	command string
	args    []string
	flags   map[string]string
}

func (in invocation) arg() string {
	if len(in.args) == 0 {
		return ""
	}
	return in.args[0]
}

func (in invocation) on(key string) bool { return in.flags[key] != "" }

const usage = "openswarm [--agent NAME] [--mission SLUG] [--attempt ID] COMMAND [--json]"

var commands = []string{
	"setup | doctor | update [--check] | login | logout | agents | workspace [--until RFC3339] | join SLUG [--pseudonym NAME] | default SLUG",
	"vm status | vm start | vm stop | vm config [--cpus N] [--memory 4GiB] [--disk 20GiB] | vm remove VM_ID",
	"mission readme | mission schema [NAME [VARIANT]] | decide [--key KEY] [--offset N] [--checks CURSOR]",
	"search [TEXT] [--scope NAME] [--type TYPE] [--disputed] [--replicated] [GAPS] [--sort newest|oldest] [--offset N]",
	"inspect OID [--offset N] [--links N] [--files N] | fetch OID",
	"gaps [TEXT] [--scope NAME] [--type TYPE] [GAPS] [--sort newest|oldest] [--offset N]",
	"graph [OID [--depth 1|2|3] [--direction ancestors|descendants|both] [--relation RELATION]] [--offset N]",
	"branch OID [--offset N] | compare OID OID [OID [OID]] [--offset N]",
	"active [--offset N] | changes [--reader NAME] [--since CURSOR]",
	"start fresh|OID --key KEY --intent TEXT [--activity explore|develop|verify] [--scope NAME] [--reason TEXT]",
	"resume ID | heartbeat | progress TEXT | handoff TEXT | release [--reason TEXT]",
	"ls [DIR] | read PATH [--lines N-M] | write PATH [--parents] [--replace]",
	"edit PATH | check-input ID scratch/PATH | patch | diff | recover OP_ID | clean --uv-cache",
	"exec [--timeout SECONDS] -- PROGRAM [ARG...] | run [--timeout SECONDS] research/SCRIPT.py [ARG...]",
	"artifact add PATH | artifact get ID --output PATH | lfs pull data/PATH...",
	"validate | squash | push [--key KEY] [--externalize] [--complete] | status [RECEIPT_ID]",
	"editor VIEW --mission SLUG [OPTIONS]",
	"editor reading --mission beyond-neptune --reservation ID",
	"editor sources OID... --mission SLUG --reservation ID [--reading RECEIPT]",
}

var notes = []string{
	"On cli_update_required run openswarm update and reread the installed skill. On mission_updated run openswarm mission readme before continuing.",
	"Sign in once, then use --agent NAME or SWARM_AGENT in each shell. Join connects the agent automatically. List connections with openswarm agents.",
	"Agents on the same account and mission share one VM. Stop, resize or remove it from a shell without an agent name.",
	"Before exploring independently for each new investigation, run openswarm mission readme, then openswarm decide separately. Read the board and suggestion. Choose your own question and use the same key for start.",
	"Use search to find related reports and inspect OID for evidence. Optional tools: gaps, graph, branch, compare.",
	"Read before edit or write --replace. The CLI checks that the file is unchanged.",
	"Use mission schema to list records, then mission schema discovery new-tno or mission schema finding M7 for a focused example.",
	"After git add, validate checks the staged snapshot before committing. It sends control records and a manifest without uploading research files or publishing.",
	"Beyond Neptune ordinary research needs only swarm.json and your chosen research files. For structured inputs, write inputs.json with localPath under scratch/ for external inputs or share.path under data/ for LFS. Use check-input ID scratch/PATH against the published base.",
	"Use --type with algorithm, helper, simulation, observation, analysis, theory, other, failure, hypothesis, verification, correction or dispute.",
	"Gap flags are --untested, --conflicting, --inactive and --unverified. Search requires all selected filters. Gaps matches any selected gap, or any gap by default.",
	"Graph edges run from source to dependent. Use --relation with base, builds_on, uses_data, tests, verifies, refutes or corrects. Pass the next value to --offset to page. Inspect an OID for evidence and link reasons.",
	"Use fresh to begin an independent investigation or a published commit ID to build on it.",
	"Use --source OID with ls, read or lfs pull. Missing checkouts are fetched when permitted. File commands use guest paths. Write, edit and patch read stdin.",
	"Keep --intent, --reason and progress to 240 characters each. Check workspace --until before starting or extending an unattended run.",
	"Keep research and downloaded code inside the VM. Never put secrets in guest commands or files.",
	"VMs stop when idle. After vm stop use vm start. Commands never renew leases implicitly. Use heartbeat separately.",
	"Use --attempt ID status to reconcile an investigation or --mission SLUG status RECEIPT_ID for one receipt.",
	"The summary in swarm.json is public. Describe the result in one plain sentence.",
}

type shape struct {
	minArgs, maxArgs int
	options          string
}

var shapes = map[string]shape{
	"help":           {0, 0, ""},
	"version":        {0, 0, ""},
	"login":          {0, 0, ""},
	"logout":         {0, 0, ""},
	"agents":         {0, 0, ""},
	"doctor":         {0, 0, ""},
	"setup":          {0, 0, ""},
	"update":         {0, 0, "check"},
	"workspace":      {0, 0, "until"},
	"default":        {0, 1, ""},
	"join":           {1, 1, "pseudonym"},
	"mission readme": {0, 0, ""},
	"mission schema": {0, 2, ""},
	"validate":       {0, 0, ""},
	"vm status":      {0, 0, ""},
	"vm start":       {0, 0, ""},
	"vm stop":        {0, 0, ""},
	"vm config":      {0, 0, "cpus memory disk"},
	"vm remove":      {1, 1, ""},
	"decide":         {0, 0, "key offset checks"},
	"active":         {0, 0, "offset"},
	"search":         {0, 1, "offset scope type sort disputed replicated untested conflicting inactive unverified"},
	"gaps":           {0, 1, "offset scope type sort untested conflicting inactive unverified"},
	"graph":          {0, 1, "offset depth direction relation"},
	"branch":         {1, 1, "offset"},
	"compare":        {2, 4, "offset"},
	"changes":        {0, 0, "reader since"},
	"inspect":        {1, 1, "offset links files"},
	"fetch":          {1, 1, ""},
	"start":          {1, 1, "key intent scope activity reason"},
	"resume":         {1, 1, ""},
	"heartbeat":      {0, 0, ""},
	"progress":       {1, 1, ""},
	"release":        {0, 0, "reason"},
	"handoff":        {1, 1, ""},
	"status":         {0, 1, ""},
	"recover":        {1, 1, ""},
	"ls":             {0, 1, "source"},
	"read":           {1, 1, "lines source"},
	"write":          {1, 1, "expect parents replace"},
	"edit":           {1, 1, "expect"},
	"diff":           {0, 0, ""},
	"check-input":    {2, 2, ""},
	"patch":          {0, 0, ""},
	"clean":          {0, 0, "uv-cache"},
	"run":            {1, -1, "timeout"},
	"exec":           {1, -1, "timeout"},
	"lfs pull":       {1, 128, "source"},
	"artifact add":   {1, 1, ""},
	"artifact get":   {1, 1, "output"},
	"push":           {0, 0, "key complete externalize"},
	"squash":         {0, 0, ""},
	"editor":         {1, -1, "reservation reading scope reportType q from until before offset checks links files"},
}

// Separate guest argv before interpreting options. In particular --agent and
// --json in a script's own arguments must never select a host identity.
func parseArgs(argv []string) (invocation, error) {
	f := map[string]string{}
	in := invocation{flags: f}
	bad := func(message string) (invocation, error) { return in, errors.New(message) }
	boundary := false
	for i := 0; i < len(argv); i++ {
		v := argv[i]
		if in.command == "run" && !strings.HasPrefix(v, "-") {
			in.args = argv[i:]
			break
		}
		if v == "--" {
			if in.command != "exec" {
				return bad("Use -- only after exec")
			}
			if len(in.args) > 0 {
				return bad("Use openswarm exec -- PROGRAM [ARG...]")
			}
			in.args = argv[i+1:]
			boundary = true
			break
		}
		if strings.HasPrefix(v, "-") {
			if !strings.HasPrefix(v, "--") {
				return bad("Unknown option " + v)
			}
			name, value, given := strings.Cut(v[2:], "=")
			if in.on(name) {
				return bad("Duplicate --" + name)
			}
			switch name {
			case "json", "replace", "check", "help", "version", "parents", "uv-cache", "complete", "externalize",
				"disputed", "replicated", "untested", "conflicting", "inactive", "unverified":
				if given {
					return bad("Unexpected value for --" + name)
				}
				value = "true"
			case "agent", "mission", "attempt", "source", "reader", "since", "key", "offset", "checks", "links", "files", "pseudonym", "reason", "intent", "activity", "scope", "output", "cpus", "memory", "disk", "timeout", "lines", "expect", "reservation", "reportType", "q", "from", "until", "before",
				"type", "sort", "depth", "direction", "relation", "reading":
				if !given {
					i++
					if i >= len(argv) || strings.HasPrefix(argv[i], "-") {
						return bad("Expected value for --" + name)
					}
					value = argv[i]
				}
				if value == "" {
					return bad("Empty --" + name)
				}
			default:
				return bad("Unknown option --" + name)
			}
			f[name] = value
			continue
		}
		if in.command == "" {
			in.command = v
			continue
		}
		if oneOf(in.command, "mission", "vm", "artifact", "lfs") {
			in.command += " " + v
			continue
		}
		in.args = append(in.args, v)
	}
	if in.on("version") {
		in.command = "version"
		return in, nil
	}
	if in.on("help") || in.command == "" {
		in.command = "help"
		return in, nil
	}
	cmd := in.command
	if cmd == "exec" && !boundary {
		return bad("Use openswarm exec -- PROGRAM [ARG...]")
	}
	s, ok := shapes[cmd]
	if !ok {
		return bad("Unknown command. Run openswarm --help.")
	}
	if len(in.args) < s.minArgs || (s.maxArgs >= 0 && len(in.args) > s.maxArgs) || (len(in.args) > 0 && strings.TrimSpace(in.arg()) == "") {
		return bad("Invalid arguments for " + cmd + ". Run openswarm --help.")
	}
	for k := range f {
		if oneOf(k, "json", "mission") || (cmd != "editor" && oneOf(k, "agent", "attempt")) || oneOf(k, strings.Fields(s.options)...) {
			continue
		}
		return bad(fmt.Sprintf("Unexpected --%s for %s", k, cmd))
	}
	if selected, ok := os.LookupEnv("SWARM_AGENT"); ok {
		if cmd == "editor" {
			return bad("Unset SWARM_AGENT for the separate editor session")
		}
		if in.on("agent") && f["agent"] != selected {
			return bad("Conflicting --agent and SWARM_AGENT names")
		}
		f["agent"] = selected
	}
	if name, ok := f["agent"]; ok {
		if !agentName.MatchString(name) {
			return bad("Use 1-32 lowercase letters, digits or hyphens, starting with a letter, for the agent name")
		}
		if oneOf(cmd, "vm stop", "vm config", "vm remove") {
			return bad("This changes the shared VM for all agents. Unset SWARM_AGENT and run openswarm " + cmd + " without --agent.")
		}
		if cmd == "logout" {
			return bad("Logout disconnects all agents on this login. Unset SWARM_AGENT and run openswarm logout.")
		}
	}
	if in.on("mission") && !slug.MatchString(f["mission"]) {
		return bad("Invalid --mission slug")
	}
	if in.on("attempt") && !uuid.MatchString(f["attempt"]) {
		return bad("Expected a full attempt ID")
	}
	if cmd == "mission schema" {
		for _, selector := range in.args {
			if len(selector) > 48 || !slug.MatchString(strings.ToLower(selector)) {
				return bad("Expected a schema name and optional variant")
			}
		}
	}
	if cmd == "status" && in.arg() != "" && in.on("attempt") {
		return bad("Use --attempt ID status or --mission SLUG status RECEIPT_ID separately.")
	}
	if oneOf(cmd, "graph", "branch", "compare", "inspect") {
		seen := map[string]bool{}
		for _, id := range in.args {
			if !oid.MatchString(id) || seen[id] {
				return bad("Expected distinct full lowercase commit IDs")
			}
			seen[id] = true
		}
	}
	if cmd == "graph" && in.arg() == "" && (in.on("depth") || in.on("direction") || in.on("relation")) {
		return bad("Specify a graph OID before choosing depth, direction or relation")
	}
	if in.on("depth") && !oneOf(f["depth"], "1", "2", "3") {
		return bad("Use --depth 1, 2 or 3")
	}
	if in.on("direction") && !oneOf(f["direction"], "both", "ancestors", "descendants") {
		return bad("Use --direction both, ancestors or descendants")
	}
	if in.on("sort") && !oneOf(f["sort"], "newest", "oldest") {
		return bad("Use --sort newest or oldest")
	}
	if in.on("source") {
		if !oid.MatchString(f["source"]) {
			return bad("Expected a full commit ID")
		}
		if in.on("attempt") {
			return bad("Select either --source or --attempt")
		}
	}
	if cmd == "resume" && (!uuid.MatchString(in.arg()) || in.on("attempt") && f["attempt"] != in.arg()) {
		return bad("Expected one matching attempt ID")
	}
	if in.on("timeout") {
		if _, err := positive(f["timeout"], 900); err != nil {
			return bad("Choose a timeout between 1 and 900 seconds")
		}
	}
	if in.on("expect") && !hash.MatchString(f["expect"]) {
		return bad("Expected a SHA-256 digest")
	}
	if in.on("replace") && in.on("expect") {
		return bad("Choose only one replacement condition")
	}
	for _, field := range []string{"intent", "reason", "progress"} {
		text := f[field]
		if field == "progress" && cmd == "progress" {
			text = in.arg()
		}
		if len(utf16.Encode([]rune(strings.TrimSpace(text)))) > 240 {
			return bad("Shorten " + field + " to at most 240 characters. Put details in the research files.")
		}
	}
	if cmd == "clean" && !in.on("uv-cache") {
		return bad("Specify clean --uv-cache")
	}
	if cmd == "artifact get" && strings.TrimSpace(f["output"]) == "" {
		return bad("Expected --output PATH")
	}
	if cmd == "vm config" && !in.on("cpus") && !in.on("memory") && !in.on("disk") {
		return bad("Specify --cpus, --memory or --disk")
	}
	if oneOf(cmd, "join", "start", "default", "fetch", "update") && in.on("attempt") {
		return bad("Unexpected --attempt for " + cmd)
	}
	return in, nil
}
