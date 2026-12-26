"""Bounded file frames for the OpenSwarm host. Never receives URLs or credentials."""

from hashlib import sha1, sha256
import fcntl
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from files import compare, directory, editable, regular, safe_path, store_chunks


MAX_SIZE = 512 * 1024 * 1024
MAX_FRAME = 8 * 1024 * 1024


def digest_file(reader, size, blob=None):
    digest = sha256()
    git = sha1(f"blob {size}\0".encode()) if blob else None
    remaining = size
    while remaining:
        block = reader.read(min(remaining, 65536))
        if not block:
            raise ValueError("File truncated during transfer")
        digest.update(block)
        if git is not None:
            git.update(block)
        remaining -= len(block)
    if reader.read(1):
        raise ValueError("File grew during transfer")
    if git is not None and git.hexdigest() != blob:
        raise ValueError("Artifact differs from its committed blob")
    return digest.hexdigest()


def incoming(size, expected):
    digest = sha256()
    reader = sys.stdin.buffer
    while size:
        block = reader.read(min(size, 65536))
        if not block:
            raise ValueError("Incomplete download")
        digest.update(block)
        size -= len(block)
        yield block
    # The host sends this final byte only after checking the entire response.
    # An interrupted channel is never permission to replace a draft.
    if reader.read(2) != b"!" or digest.hexdigest() != expected:
        raise ValueError("Invalid download digest or missing confirmation")


def transfer(action, kind, path, *args):
    if kind == "lfs":
        if action == "receive" or not re.fullmatch(r"[a-f0-9]{64}", path):
            raise ValueError("Invalid LFS object")
        folder = os.path.join(".git", "lfs", "objects", path[:2], path[2:4])
        name = path
    elif kind in ("file", "record"):
        if kind == "record" and (path == "swarm.json" or not re.fullmatch(r"[a-z]+\.json", path)):
            raise ValueError("Invalid artifact record")
        if action == "receive" and kind == "file" and not path.startswith(("data/", "scratch/")):
            raise ValueError("Invalid download destination")
        check = editable if action == "receive" else safe_path
        check(path, [path] if kind == "record" else [])
        folder, name = os.path.split(path)
    else:
        raise ValueError("Invalid transfer kind")
    create = action == "receive" and path.startswith("scratch/")
    with directory(folder, create=create) as parent:
        if action == "receive":
            size, expected, before = args
            if not 1 <= int(size) <= MAX_SIZE or not re.fullmatch(r"[a-f0-9]{64}", expected):
                raise ValueError("Invalid download")
            space = os.fstatvfs(parent)
            if space.f_bavail * space.f_frsize < int(size) + 16 * 1024 * 1024:
                raise ValueError("Insufficient free space on the mission disk")
            compare(parent, name, before or None)
            store_chunks(parent, name, incoming(int(size), expected), before or None)
            return
        with regular(parent, name) as reader:
            size = os.fstat(reader.fileno()).st_size
            if not 1 <= size <= MAX_SIZE:
                raise ValueError("Invalid transfer size")
            if action == "probe":
                print(json.dumps({"oid": digest_file(reader, size, *args), "size": size}))
                return
            if action != "read":
                raise ValueError("Unknown transfer action")
            offset, length, total = map(int, args)
            if total != size or offset < 0 or not 1 <= length <= MAX_FRAME or offset + length > size:
                raise ValueError("Invalid upload range")
            reader.seek(offset)
            block = reader.read(length)
            if len(block) != length:
                raise ValueError("File changed during upload")
            sys.stdout.buffer.write(block)


if __name__ == "__main__":
    try:
        os.umask(0o077)
        with directory(sys.argv[2]) as worktree:
            if not os.path.samestat(os.stat("."), os.fstat(worktree)):
                raise ValueError("Unexpected worktree")
            if sys.argv[1] == "receive":
                fcntl.flock(worktree, fcntl.LOCK_EX | fcntl.LOCK_NB)
            transfer(sys.argv[1], *sys.argv[3:])
    except FileNotFoundError:
        if sys.argv[1] != "probe":
            raise SystemExit("Missing transfer file") from None
        print("null")
    except (OSError, ValueError):
        raise SystemExit("Transfer failed. Check the file, digest and destination.") from None
