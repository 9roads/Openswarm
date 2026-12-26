"""Create fresh or detached VM worktrees without checking out untrusted Git files."""

from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from files import directory, regular, store


# Keep the entire allowlist small. The guest has no remote or credential
# helper. LFS is used locally for cleaning, never for network operations.
CONFIG = """[core]
    repositoryformatversion = 0
    filemode = true
    bare = false
    logallrefupdates = true
    hooksPath = /dev/null
    fsmonitor = false
    attributesFile = /dev/null
    excludesFile = /dev/null
[user]
    name = USERNAME
    email = anonymous@example.invalid
[lfs]
    repositoryformatversion = 0
[filter "lfs"]
    clean = /usr/bin/git-lfs clean -- %f
    smudge = /usr/bin/git-lfs smudge --skip -- %f
    process = /usr/bin/git-lfs filter-process --skip
    required = true
"""
PSEUDONYM = r"[\w][\w .-]{0,63}"
EXCLUDE = b"/scratch/\n__pycache__/\n"


def git(root, *args, limit=None, error="Cannot verify all Git state. Preserve the mission disk"):
    command = ["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", *args]
    if limit is None:
        return subprocess.check_output(command, cwd=root, stdin=subprocess.DEVNULL, timeout=30)
    # Inspection must fail on warnings (e.g. broken refs) or unbounded output.
    # The SDK also bounds the lifetime of the whole inspection.
    with subprocess.Popen(command, cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as proc:
        try:
            data = proc.stdout.read(limit + 1)
            if len(data) > limit or proc.wait(timeout=30) != 0:
                raise ValueError(error)
            return data
        finally:
            if proc.poll() is None:
                proc.kill()


def read(path, limit=4096):
    with directory(path.parent) as parent, regular(parent, path.name) as f:
        data = f.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Unexpected Git metadata size")
        return data


def prepare(repo, username):
    if not re.fullmatch(PSEUDONYM, username) or username != username.strip():
        raise ValueError("Use a short public pseudonym with letters, digits, spaces, dots or dashes")
    if os.path.lexists(repo):
        return
    # Git init only ever sees a fresh directory, even on an interrupted join.
    with tempfile.TemporaryDirectory(dir=repo.parent) as temp:
        path = Path(temp)
        git(path, "init", "--template=", "-q", "--object-format=sha1", "-b", "main")
        (path / ".git/config").write_text(CONFIG.replace("USERNAME", username))
        (path / ".git/info").mkdir(exist_ok=True)
        (path / ".git/info/exclude").write_bytes(EXCLUDE)
        os.rename(path, repo)


def check_repo(repo):
    common = repo / ".git"
    with directory(common / "objects/info"), directory(common / "refs"):
        pass
    if not re.fullmatch(re.escape(CONFIG).replace("USERNAME", PSEUDONYM),
                        read(common / "config").decode()):
        raise ValueError("Unexpected repository configuration")
    if read(common / "info/exclude") != EXCLUDE:
        raise ValueError("Unexpected Git exclusion rules")
    for path in ("objects/info/alternates", "objects/info/http-alternates", "info/grafts",
                 "info/attributes", "config.worktree"):
        if os.path.lexists(common / path):
            raise ValueError("Unexpected object store or Git configuration")
    if read(common / "HEAD") != b"ref: refs/heads/main\n":
        raise ValueError("Mission repository changed")


def attempt_branch(root):
    return "openswarm/" + root.name


def attempt_head(root):
    return f"ref: refs/heads/{attempt_branch(root)}\n".encode()


def check_worktree(repo, root, inspecting=False):
    gitdir = repo / ".git/worktrees" / root.name
    head = read(gitdir / "HEAD")
    fresh = root.parent.name == "attempts" and head == attempt_head(root)
    if (read(root / ".git") != f"gitdir: {gitdir}\n".encode()
            or read(gitdir / "gitdir") != f"{root}/.git\n".encode()
            or read(gitdir / "commondir") != b"../..\n"
            or os.path.lexists(gitdir / "config.worktree")
            or not (fresh or re.fullmatch(rb"[a-f0-9]{40}\n", head))):
        raise ValueError("Use the registered investigation worktree")
    # Reject indirect symbolic refs before a commit or squash can update a
    # different worktree's branch through an otherwise valid HEAD.
    if fresh and git(root, "symbolic-ref", "HEAD", limit=128) != head.removeprefix(b"ref: "):
        raise ValueError("Investigation branch changed")
    if not os.path.lexists(gitdir / "openswarm"):
        return False
    if read(gitdir / "openswarm") != os.fsencode(root):
        raise ValueError("Worktree mapping changed")
    if root.parent.name == "fetches" and not inspecting:
        if (git(root, "rev-parse", "--verify", "HEAD").strip().decode() != root.name
                or git(root, "status", "--porcelain")):
            raise ValueError("Fetched contribution changed")
    return True


def entries(path, allowed, error):
    with directory(path) as fd, os.scandir(fd) as children:
        names = set()
        for child in children:
            # Each host-authorized name can appear at most once in this inventory.
            if child.name not in allowed or child.name in names:
                raise ValueError(error)
            if not child.is_dir(follow_symlinks=False):
                raise ValueError("Unexpected guest worktree entry. Preserve the mission disk")
            names.add(child.name)
        return names


def untouched_draft(root, draft, index, status):
    hashes = draft["hashes"]
    if draft["tracked"]:
        # Research based on a contribution and the next draft after a push
        # change just swarm.json. Every other tracked file must be clean.
        if (hashes.keys() != {"swarm.json"} or status != b" M swarm.json\n"
                or any(not item.startswith(b"H ") for item in index)):
            return False
    else:
        # Only the trusted attributes are staged for a fresh research draft.
        # Record-only follow-ups start with their parent's records unstaged.
        expected = {(b"H " if path == ".gitattributes" else b"? ") + path.encode() for path in hashes}
        if set(index) != expected:
            return False
        if draft["base"] is None:
            if status != (b"A  .gitattributes\n" if ".gitattributes" in hashes else b""):
                return False
        elif not status or any(not line.startswith(b"D  ") for line in status.splitlines()):
            return False
    with directory(root) as parent:
        for path, digest in hashes.items():
            with regular(parent, path) as f:
                data = f.read(16385)
                if (os.fstat(f.fileno()).st_mode & 0o111 or len(data) > 16384
                        or sha256(data).hexdigest() != digest):
                    return False
    return True


def inspect_clean(root, gitdir, draft=None):
    for path in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply",
                 "rebase-merge", "sequencer", "index.lock", "HEAD.lock", "locked"):
        if os.path.lexists(gitdir / path):
            raise ValueError(f"Unfinished Git operation in {root.name}")
    if gitdir.name != ".git" and git(root, "for-each-ref", "--count=1", "refs/worktree",
                                     "refs/bisect", "refs/rewritten", limit=4096):
        raise ValueError(f"Unexpected Git ref in {root.name}. Preserve it before removal")
    # Both skip-worktree and assume-unchanged can hide edits from status.
    # Exclude only the disposable paths, never a guest-written .gitignore.
    index = git(root, "ls-files", "-v", "-z", "--cached", "--others",
                "--exclude=/scratch/", "--exclude=__pycache__/", limit=2 * 1024 * 1024)
    entries = index.removesuffix(b"\0").split(b"\0") if index else []
    status = git(root, "status", "--porcelain", "--untracked-files=no", limit=65536)
    if not status and all(item.startswith(b"H ") for item in entries):
        return
    if draft and untouched_draft(root, draft, entries, status):
        return
    raise ValueError(f"Unpublished work in {root.name}. Preserve it before removal")


def inspect_removal(repo, options):
    # Check all three inventories. A worktree may still contain drafts after a
    # failed checkout or an interrupted Git move, even if its mapping is gone.
    common = repo / ".git"
    attempts = options["attempts"]
    allowed = options["refs"]
    fetches = {oid for name, oid in allowed.items()
               if name == "refs/swarm/fetch/" + oid and re.fullmatch(r"[a-f0-9]{40}", oid)}
    missing = "Unregistered or missing worktree. Preserve the mission disk"
    sources = entries(repo.parent / "fetches", fetches, missing)
    trees = entries(repo.parent / "attempts", attempts, missing)
    if any(not attempts[name]["incomplete"] for name in attempts.keys() - trees):
        raise ValueError(missing)
    metadata = common / "worktrees"
    worktrees = sources | trees
    changed = "Git worktree registration changed. Preserve the mission disk"
    try:
        registered = entries(metadata, worktrees, changed)
    except FileNotFoundError:
        registered = set()
    if registered != worktrees:
        raise ValueError(changed)

    for name in sorted(registered):
        fetched = name in sources
        root = repo.parent / ("fetches" if fetched else "attempts") / name
        expected_tip = name if fetched else attempts[name]["base"]
        if not check_worktree(repo, root, inspecting=True):
            raise ValueError(f"Unpublished or incomplete work in {name}. Preserve it before removal")
        head = read(metadata / name / "HEAD")
        # A fresh worktree has its own branch. Only an acknowledged tip (or
        # an unborn HEAD on a closed draft) may disappear with the disk.
        if head == attempt_head(root):
            if expected_tip:
                allowed["refs/heads/" + attempt_branch(root)] = expected_tip
            actual = git(root, "rev-parse", "--revs-only", "HEAD", limit=41).strip().decode()
            if actual != (expected_tip or ""):
                raise ValueError(f"Unpublished work in {name}. Preserve it before removal")
        elif head.decode().strip() != expected_tip:
            raise ValueError(f"Unpublished work in {name}. Preserve it before removal")
        inspect_clean(root, metadata / name, None if fetched else attempts[name].get("draft"))

    expected = {(name + "\0" + oid + "\0").encode() for name, oid in allowed.items()}
    # Allow exactly one newline-terminated record per managed ref.
    limit = sum(len(ref) + 1 for ref in expected)
    unexpected = "Unexpected Git ref or stash. Preserve it before removal"
    refs = set(git(repo, "for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)",
                   limit=limit, error=unexpected).splitlines())
    if not refs <= expected:
        raise ValueError(unexpected)
    if any(("refs/swarm/fetch/" + oid + "\0" + oid + "\0").encode() not in refs for oid in sources):
        raise ValueError("Fetched worktree has no verified ref. Preserve the mission disk")

    inspect_clean(repo, common)


def materialize(repo, root, oid, files, index):
    common = repo / ".git/worktrees" / root.name
    if not os.path.lexists(root):
        if oid is None:
            git(repo, "worktree", "add", "--orphan", "-b", attempt_branch(root), "--", str(root))
        else:
            git(repo, "worktree", "add", "--detach", "--no-checkout", "--", str(root), oid)
    if check_worktree(repo, root):
        return
    if oid is None:
        if read(common / "HEAD") != attempt_head(root) or git(root, "rev-parse", "--revs-only", "HEAD"):
            raise ValueError("Incomplete checkout has local commits")
    elif read(common / "HEAD").strip().decode() != oid:
        raise ValueError("Incomplete checkout has local commits")
    # Resume an interrupted materialization by filling only missing files.
    # An existing, modified file always belongs to the participant.
    for name, text in files.items():
        path = Path(name)
        if path.is_absolute() or ".." in path.parts or ".git" in path.parts:
            raise ValueError("Invalid snapshot path")
        data = text.encode("utf-8")
        with directory(root / path.parent, create=True) as parent:
            try:
                with regular(parent, path.name) as existing:
                    if existing.read(len(data) + 1) != data:
                        raise ValueError("Incomplete checkout has local edits")
            except FileNotFoundError:
                store(parent, path.name, data)
    if oid is not None:
        git(root, "read-tree", oid if index else "--empty")
    elif ".gitattributes" in files:
        git(root, "add", "--", ".gitattributes")
    with directory(common) as parent:
        store(parent, "openswarm", os.fsencode(root))


def main(action, repo, root, home, options):
    oid = options.get("oid")
    if root != repo and (root.parent not in (repo.parent / "attempts", repo.parent / "fetches")
                         or not re.fullmatch(r"[a-z0-9-]{1,64}", root.name)):
        raise ValueError("Invalid guest worktree")
    existing = os.path.lexists(repo)
    if action == "init":
        prepare(repo, options["username"])
    check_repo(repo)
    with directory(home, create=True):
        pass
    with directory(root.parent):
        pass
    ready = existing if root == repo else os.path.lexists(root) and check_worktree(repo, root)
    if action == "inspect":
        if root != repo or not existing:
            raise ValueError("Incomplete mission workspace")
        inspect_removal(repo, options)
    elif action == "snapshot" and not ready:
        materialize(repo, root, oid, options["files"], options["index"])
        ready = True
    elif action == "draft":
        # A late receipt must not overwrite edits made after the original push.
        if (ready and git(root, "rev-parse", "HEAD").strip().decode() == oid
                and not git(root, "status", "--porcelain")):
            original = git(root, "cat-file", "blob", oid + ":swarm.json")
            with directory(root) as parent:
                store(parent, "swarm.json", options["draft"].encode(), sha256(original).hexdigest())
    elif action == "check" and not ready:
        raise ValueError("Incomplete workspace. Resume the investigation or join again")
    print("ready" if ready else "pending")


if __name__ == "__main__":
    try:
        main(sys.argv[1], *map(Path, sys.argv[2:]), json.load(sys.stdin))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from None
