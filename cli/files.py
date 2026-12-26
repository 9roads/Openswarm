"""Worktree file operations for the unprivileged user in a mission VM."""

from contextlib import contextmanager, ExitStack
from hashlib import sha256
import codecs
import fcntl
import json
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile


def component(name):
    if not name or name in (".", "..") or "/" in name or "\0" in name:
        raise ValueError("Invalid path component")


@contextmanager
def directory(path, create=False):
    """Anchor each lookup to the previous directory, including the worktree root."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    path = os.fspath(path)
    fd = os.open("/" if path.startswith("/") else ".", flags)
    try:
        for part in path.split("/"):
            if part in ("", "."):
                continue
            component(part)
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


@contextmanager
def regular(parent, name):
    """Refuse special files before opening them. Recheck the opened inode."""
    component(name)
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
        raise ValueError("Expected a regular file without links")
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    with os.fdopen(fd, "rb") as f:
        opened = os.fstat(fd)
        if not os.path.samestat(before, opened) or opened.st_nlink != 1:
            raise ValueError("File changed during lookup")
        yield f


def compare(parent, name, expect):
    if expect is None:
        try:
            os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            return
        raise ValueError("conflict: destination exists. Read it and supply --expect SHA256")
    if not re.fullmatch(r"[a-f0-9]{64}", expect):
        raise ValueError("Expected a lowercase SHA-256 digest")
    try:
        with regular(parent, name) as f:
            if os.fstat(f.fileno()).st_size > 512 * 1024 * 1024:
                raise ValueError("File exceeds the digest limit")
            digest = sha256()
            size = 0
            while chunk := f.read(65536):
                size += len(chunk)
                if size > 512 * 1024 * 1024:
                    raise ValueError("File exceeds the digest limit")
                digest.update(chunk)
            if digest.hexdigest() != expect:
                raise ValueError("conflict: file changed. Read the file again")
    except FileNotFoundError:
        raise ValueError("conflict: file removed") from None


def store(parent, name, data, expect=None):
    return store_chunks(parent, name, (data,), expect)


def store_chunks(parent, name, chunks, expect=None):
    """Publish a complete file in one operation. Never clobber on create."""
    component(name)
    temp = ".openswarm-" + secrets.token_hex(16)
    digest = sha256()
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as out:
            for chunk in chunks:
                digest.update(chunk)
                out.write(chunk)
            out.flush()
            os.fsync(fd)
        compare(parent, name, expect)
        if expect is None:
            os.link(temp, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        else:
            os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
    finally:
        try:
            os.unlink(temp, dir_fd=parent)
        except FileNotFoundError:
            pass
    return digest.hexdigest()


def safe_path(path, records, *, folder=False):
    parts = path.split("/")
    if len(path) > 240 or len(parts) > 5:
        raise ValueError("File path too long")
    if (folder or len(parts) > 1) and parts[0] not in ("research", "data", "scratch"):
        raise ValueError("Expected research/, data/ or scratch/")
    if not folder and len(parts) == 1 and path not in records:
        raise ValueError("Not a mission record")
    for index, name in enumerate(parts):
        if (parts[0] == "research" and index == len(parts) - 1
                and not folder and name in ("__init__.py", "__main__.py")):
            continue
        if (not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", name) or name.endswith(".")
                or re.match(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", name, re.I)):
            raise ValueError("Invalid file path")


def editable(path, records):
    safe_path(path, records)
    for name in path.lower().split("/"):
        if (name in {"agents.md", "agents.override.md", "claude.md", "claude.local.md",
                     "pyproject.toml", "uv.toml", "uv.lock", "pip.conf", "setup.cfg",
                     "setup.py", "gitconfig", "package.json", "package-lock.json"}
                or name.endswith(".py.lock")):
            raise ValueError("Cannot edit instructions, tool settings or script locks")


def bounded(source, limit):
    data = source.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"Too large. Limit is {limit} bytes")
    return data


def payload(options, source, limit):
    data = bounded(source, limit)
    if sha256(data).hexdigest() != options.get("inputSha256"):
        raise ValueError("Incomplete guest input. No file was changed")
    return data


def text(data):
    if b"\0" in data:
        raise ValueError("Expected text without NUL bytes")
    return data.decode("utf-8")


def list_files(path, records):
    if path != ".":
        safe_path(path, records, folder=True)
    entries = []
    truncated = False
    with directory(path) as folder, os.scandir(folder) as listing:
        for index, entry in enumerate(listing):
            if index == 256:
                truncated = True
                break
            name = entry.name if path == "." else path + "/" + entry.name
            st = entry.stat(follow_symlinks=False)
            is_dir = stat.S_ISDIR(st.st_mode)
            if name != ".gitattributes":
                try:
                    safe_path(name, records, folder=is_dir)
                except ValueError:
                    continue
            kind = "blocked"
            if stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
                kind = "file"
            elif is_dir:
                kind = "directory"
            entries.append({"path": name, "kind": kind, "bytes": st.st_size})
    entries.sort(key=lambda e: e["path"])
    return {"path": path, "entries": entries, "truncated": truncated}


def read_file(path, records, lines):
    if path != ".gitattributes":
        safe_path(path, records)
    first, last = 1, 999999999
    if lines is not None:
        if not re.fullmatch(r"[1-9][0-9]{0,8}-[1-9][0-9]{0,8}", lines):
            raise ValueError("Use --lines FIRST-LAST with one-based line numbers")
        first, last = map(int, lines.split("-"))
        if last < first:
            raise ValueError("Reversed line range")
    digest = sha256()
    utf8 = codecs.getincrementaldecoder("utf-8")()
    result = bytearray()
    maximum = 256 * 1024
    size, line = 0, 1
    truncated = False
    with directory(os.path.dirname(path)) as fd, regular(fd, os.path.basename(path)) as f:
        while chunk := f.read(65536):
            size += len(chunk)
            if size > 512 * 1024 * 1024:
                raise ValueError("File exceeds the read limit")
            if b"\0" in chunk:
                raise ValueError("Expected UTF-8 text without NUL bytes")
            utf8.decode(chunk)
            digest.update(chunk)
            if truncated or line > last:
                continue
            after = line + chunk.count(b"\n")
            if after >= first:
                start = 0
                for _ in range(first - line):
                    start = chunk.index(b"\n", start) + 1
                end = len(chunk)
                for _ in range(after - last):
                    end = chunk.rindex(b"\n", 0, end)
                selected = chunk[start:end + 1]
                remaining = maximum - len(result)
                truncated = len(selected) > remaining
                result.extend(selected[:remaining])
            line = after
    utf8.decode(b"", final=True)
    # A byte cap can fall inside a multibyte character.
    value = codecs.getincrementaldecoder("utf-8")().decode(result, final=not truncated)
    return {"path": path, "text": value, "bytes": size,
            "sha256": digest.hexdigest(), "truncated": truncated}


def limit_for(path, limits):
    if "/" not in path:
        return limits["record"]
    if path.startswith("research/"):
        return limits["text"]
    return 16 * 1024 * 1024


def change(action, options, source):
    path, expect = options["path"], options.get("expect")
    editable(path, options["records"])
    limit = limit_for(path, options["limits"])
    name = os.path.basename(path)
    if action == "edit":
        if not expect:
            raise ValueError("Use edit with --expect SHA256")
        edit = json.loads(text(payload(options, source, options["limits"]["inline"])))
        if (not isinstance(edit, dict) or set(edit) != {"old", "new"}
                or not all(isinstance(s, str) for s in edit.values()) or not edit["old"]):
            raise ValueError("Expected old and new strings and a nonempty search")
        with directory(os.path.dirname(path)) as fd, regular(fd, name) as f:
            original = bounded(f, limit)
        if sha256(original).hexdigest() != expect:
            raise ValueError("conflict: file changed. Read the file again")
        old = text(original)
        needle = edit["old"]
        match = old.find(needle)
        if match < 0 or old.find(needle, match + 1) != -1:
            raise ValueError("conflict: edit must match exactly once")
        data = old.replace(needle, edit["new"], 1).encode()
        if len(data) > limit:
            raise ValueError("Edit exceeds the file limit")
        text(data)
    else:
        data = payload(options, source, limit)
        if not path.startswith(("data/", "scratch/")):
            text(data)
    create = action == "write" and options.get("parents", False) and expect is None
    with directory(os.path.dirname(path), create) as fd:
        digest = store(fd, name, data, expect)
    return {"path": path, "sha256": digest, "bytes": len(data)}


def patch_paths(data, records, maximum):
    """Accept text hunks and normal regular-file headers. Never infer a name from Git output."""
    paths = set()

    def include(name, prefix=""):
        if not name.startswith(prefix):
            raise ValueError("Use a/ and b/ prefixes in unified diffs")
        path = name[len(prefix):]
        editable(path, records)
        paths.add(path)
        if len(paths) > maximum:
            raise ValueError("Too many patch paths")

    old = new = 0
    for line in text(data).split("\n"):
        if line == r"\ No newline at end of file":
            continue
        if old or new:
            if not line or line[0] not in " +-":
                raise ValueError("Invalid patch body")
            old -= line[0] != "+"
            new -= line[0] != "-"
            if min(old, new) < 0:
                raise ValueError("Invalid patch hunk counts")
            continue
        if line.startswith("diff --git "):
            left, right = line[11:].split(" ")
            include(left, "a/")
            include(right, "b/")
        elif line.startswith(("--- ", "+++ ")):
            name = line[4:]
            if name != "/dev/null":
                include(name, "a/" if line.startswith("--- ") else "b/")
        elif line.startswith(("rename from ", "rename to ")):
            include(line.split(" ", 2)[2])
        elif line.startswith("@@ "):
            match = re.fullmatch(r"@@ -[0-9]+(?:,([0-9]+))? \+[0-9]+(?:,([0-9]+))? @@.*", line)
            if not match:
                raise ValueError("Invalid patch hunk")
            old, new = (int(n or 1) for n in match.groups())
        elif line and not re.fullmatch(
                r"(?:new file|deleted file) mode 100644|similarity index [0-9]+%|"
                r"index [0-9a-f]+\.\.[0-9a-f]+(?: 100644)?", line):
            raise ValueError("Unsupported patch header or mode")
    if old or new or not paths:
        raise ValueError("Incomplete patch")
    return sorted(paths)


def snapshot(base, paths, limits):
    files = {}
    total = 0
    for path in paths:
        try:
            with directory(os.path.join(base, os.path.dirname(path))) as fd:
                with regular(fd, os.path.basename(path)) as f:
                    data = bounded(f, min(limits["inline"] - total, limit_for(path, limits)))
        except FileNotFoundError:
            files[path] = None
            continue
        total += len(data)
        text(data)
        files[path] = data
    return files


def fingerprint(data):
    return sha256(data).hexdigest() if data is not None else None


def apply_patch(data, records, limits):
    paths = patch_paths(data, records, limits["files"])
    before = snapshot(".", paths, limits)
    # Keep Git away from the real worktree, including local configuration,
    # attributes and the index. Only the approved files enter the staging area.
    with tempfile.TemporaryDirectory(dir=os.path.realpath("/tmp")) as stage:
        for path, original in before.items():
            if original is not None:
                with directory(os.path.join(stage, os.path.dirname(path)), create=True) as fd:
                    store(fd, os.path.basename(path), original)
        env = {
            "PATH": "/usr/bin:/bin",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CEILING_DIRECTORIES": os.path.realpath(os.path.dirname(stage)),
        }
        for args in (["--check"], []):
            result = subprocess.run(
                ["/usr/bin/git", "apply", *args, "-"], input=data, cwd=stage,
                env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15,
            )
            if result.returncode:
                raise ValueError("conflict: patch did not apply cleanly")
        after = snapshot(stage, paths, limits)
    changes = [p for p in paths if before[p] != after[p]]
    if not changes:
        raise ValueError("Empty patch")
    with ExitStack() as stack:
        parents = {}
        for path in changes:
            parent = stack.enter_context(directory(os.path.dirname(path), create=True))
            compare(parent, os.path.basename(path), fingerprint(before[path]))
            parents[path] = parent

        def publish(path, expected, replacement):
            parent, name = parents[path], os.path.basename(path)
            if replacement is None:
                compare(parent, name, fingerprint(expected))
                os.unlink(name, dir_fd=parent)
            else:
                store(parent, name, replacement, fingerprint(expected))

        # Defer normal cancellation through the short commit. A failed
        # replacement rolls back only files still matching this operation.
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
        written = []
        try:
            for path in changes:
                publish(path, before[path], after[path])
                written.append(path)
        except Exception:
            for path in reversed(written):
                publish(path, after[path], before[path])
            raise
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    return {"files": [{"path": p, "sha256": fingerprint(after[p])} for p in changes]}


def operate(action, options, source):
    records = options["records"]
    with directory(options["root"]) as root:
        if not os.path.samestat(os.stat("."), os.fstat(root)):
            raise ValueError("Unexpected worktree")
        # The host also serializes worktree changes. An interrupted client
        # cannot release this guest lock while its helper is still writing.
        lock = fcntl.LOCK_SH if action in ("ls", "read") else fcntl.LOCK_EX
        fcntl.flock(root, lock | fcntl.LOCK_NB)
        if action == "ls":
            return list_files(options["path"], records)
        if action == "read":
            return read_file(options["path"], records, options.get("lines"))
        if action in ("write", "edit"):
            return change(action, options, source)
        if action == "patch":
            data = payload(options, source, options["limits"]["inline"])
            return apply_patch(data, records, options["limits"])
        if action == "clean":
            with directory(options["home"]) as home:
                try:
                    shutil.rmtree("uv-cache", dir_fd=home)
                except FileNotFoundError:
                    pass
            return {"removed": "uv-cache"}
        raise ValueError("Unknown guest file operation")


if __name__ == "__main__":
    try:
        os.umask(0o077)
        result = operate(sys.argv[1], json.loads(sys.argv[2]), sys.stdin.buffer)
        print(json.dumps(result, ensure_ascii=False))
    except UnicodeError:
        sys.exit("Expected valid UTF-8")
    except FileNotFoundError:
        sys.exit("File or parent directory missing. Use write --parents to create directories")
    except FileExistsError:
        sys.exit("conflict: destination exists")
    except BlockingIOError:
        sys.exit("conflict: another writer holds this worktree")
    except (OSError, subprocess.SubprocessError):
        sys.exit("Unsafe path or file operation failed. Refusing links and special files")
    except ValueError as exc:
        sys.exit(str(exc))
