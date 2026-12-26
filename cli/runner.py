"""Reviewed PEP 723 launcher, installed read-only in each mission VM."""

from hashlib import sha256
import json
import operator
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from files import bounded, directory, regular, safe_path, store, text


TOOLS = Path(__file__).parent
UV = str(TOOLS / "bin/uv")
REPORT = "openswarm-run.json"
SCHEMA = "openswarm.run.v1"


def check_python(requirement):
    # uv can merely warn when an explicit interpreter conflicts with the
    # script. Accept a bounded subset of PEP 440 for final Python releases.
    if not isinstance(requirement, str) or len(requirement) > 160:
        raise ValueError("Invalid requires-python")
    current = sys.version_info[:3]
    checks = {"==": operator.eq, "!=": operator.ne, ">=": operator.ge,
              "<=": operator.le, "<": operator.lt, ">": operator.gt}
    for spec in requirement.split(","):
        match = re.fullmatch(r"(==|!=|>=|<=|~=|>|<)\s*([0-9]+(?:\.[0-9]+){0,2})(\.\*)?", spec.strip())
        if not match:
            raise ValueError("Use numeric requires-python constraints")
        op, value, wildcard = match.groups()
        release = tuple(map(int, value.split(".")))
        padded = release + (0,) * (3 - len(release))
        if wildcard:
            valid = op in ("==", "!=") and checks[op](current[:len(release)], release)
        elif op == "~=":
            valid = len(release) > 1 and current >= padded and current[:len(release) - 1] == release[:-1]
        else:
            valid = checks[op](current, padded)
        if not valid:
            raise ValueError("Incompatible requires-python for the pinned guest Python")


def check_recipe(data):
    source = text(data).replace("\r\n", "\n")
    lines = source.split("\n")
    if lines[0] != "# /// script" or source.count("# /// script") != 1:
        raise ValueError("Start with a single # /// script dependency block")
    try:
        end = lines.index("# ///", 1)
        if any(not line.startswith("# ") and line != "#" for line in lines[1:end]):
            raise ValueError()
        recipe = tomllib.loads("\n".join(line[2:] for line in lines[1:end]))
    except (ValueError, RecursionError):
        raise ValueError("Invalid inline Python script metadata") from None
    pins = recipe.get("dependencies")
    if (set(recipe) - {"requires-python", "dependencies"}
            or not isinstance(pins, list) or len(pins) > 128):
        raise ValueError("Declare dependencies = [] or exact package pins. No tool or index settings.")
    if "requires-python" in recipe:
        check_python(recipe["requires-python"])
    seen = set()
    for pin in pins:
        if (not isinstance(pin, str) or len(pin) > 160 or not re.fullmatch(
                r"[a-zA-Z0-9][a-zA-Z0-9_.-]*==[0-9][a-zA-Z0-9_.+-]*", pin)):
            raise ValueError("Use exact package pins like numpy==2.3.5 without URLs or local paths")
        name = re.sub(r"[._-]+", "-", pin.split("==")[0].lower())
        if name in seen:
            raise ValueError("Duplicate dependency")
        seen.add(name)


def checked_script(path):
    safe_path(path, [])
    if not path.startswith("research/") or not path.endswith(".py"):
        raise ValueError("Expected research/SCRIPT.py")
    name = os.path.basename(path)
    with directory(os.path.dirname(path)) as parent, regular(parent, name) as f:
        try:
            os.stat(name + ".lock", dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError("Use exact inline package pins. External script locks are not accepted")
        data = bounded(f, 128 * 1024)
    check_recipe(data)
    return sha256(data).hexdigest()


def inputs(records):
    """Fingerprint active mission records and bounded, selected data before execution."""
    result = {}
    remaining = 4 * 512 * 1024 * 1024 + 1024 * 1024
    entries = 0

    def add(parent, name, path):
        nonlocal remaining
        with regular(parent, name) as f:
            digest = sha256()
            while chunk := f.read(65536):
                remaining -= len(chunk)
                if remaining < 0:
                    raise ValueError("Selected data exceeds the input limit")
                digest.update(chunk)
            result[path] = digest.hexdigest()

    def visit(path):
        nonlocal entries
        with directory(path) as folder, os.scandir(folder) as listing:
            for entry in listing:
                entries += 1
                if entries > 64:
                    raise ValueError("Too many data inputs")
                child = path + "/" + entry.name
                is_dir = entry.is_dir(follow_symlinks=False)
                safe_path(child, [], folder=is_dir)
                if is_dir:
                    visit(child)
                else:
                    add(folder, entry.name, child)

    with directory(".") as root:
        for record in records:
            if not re.fullmatch(r"[a-z0-9_-]+\.json", record):
                raise ValueError("Unexpected mission record")
            try:
                add(root, record, record)
            except FileNotFoundError:
                pass
        try:
            os.stat("data", dir_fd=root, follow_symlinks=False)
        except FileNotFoundError:
            return result
        visit("data")
    return result


def arguments(args, selected):
    # Keep only public switches, numeric seeds and declared relative inputs.
    # Generic option values, paths and opaque arguments may contain secrets.
    sanitized = []
    seed = None
    for i, value in enumerate(args):
        match = re.fullmatch(r"--seed=([0-9]{1,16})", value)
        if match:
            seed = int(match[1])
        elif i and args[i - 1] == "--seed" and re.fullmatch(r"[0-9]{1,16}", value):
            seed = int(value)
        elif value not in ("--seed", "--json", "--help", "--verbose") and value not in selected:
            value = "[redacted]"
        sanitized.append(value)
    return sanitized, seed


def packages(env, script):
    # Ask uv for *this* script's installed environment. A second resolution
    # might silently change a transitive dependency between the two steps.
    def inspect(*args):
        return subprocess.check_output(
            [UV, *args, "--offline", "--no-config", "--no-python-downloads"],
            env=env, stderr=subprocess.DEVNULL, timeout=10,
        )

    python = inspect("python", "find", "--script", script).decode().strip()
    if not python.startswith(env["UV_CACHE_DIR"] + "/"):
        raise ValueError("Unexpected script environment")
    installed = json.loads(inspect("pip", "list", "--format", "json", "--python", python))
    result = {}
    for package in installed:
        name, version = package["name"], package["version"]
        if (not re.fullmatch(r"[a-zA-Z0-9_.-]{1,160}", name)
                or not re.fullmatch(r"[0-9][a-zA-Z0-9_.!+-]{0,159}", version)):
            raise ValueError("Invalid package metadata")
        result[name] = version
    return result


def save_report(report, expected):
    content = (json.dumps(report, sort_keys=True, indent=2) + "\n").encode()
    if len(content) > 128 * 1024:
        raise ValueError("Reproducibility record too large")
    with directory("scratch", create=True) as scratch:
        return store(scratch, REPORT, content, expected)


def run(options, args):
    with directory(options["root"]) as root:
        if not os.path.samestat(os.stat("."), os.fstat(root)):
            raise ValueError("Unexpected worktree")
    script = options["script"]
    digest = checked_script(script)
    home = options["home"]
    for folder in ("tmp", "uv-cache"):
        with directory(os.path.join(home, folder), create=True):
            pass
    with directory("scratch", create=True) as scratch:
        expected = None
        try:
            with regular(scratch, REPORT) as previous:
                data = bounded(previous, 128 * 1024)
                previous = json.loads(data)
                if not isinstance(previous, dict) or previous.get("schema") != SCHEMA:
                    raise ValueError("Move the existing scratch/" + REPORT + " first")
                expected = sha256(data).hexdigest()
        except FileNotFoundError:
            pass
    env = {
        "PATH": "/opt/openswarm/bin:/usr/local/bin:/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "HOME": home,
        "TMPDIR": home + "/tmp",
        "UV_CACHE_DIR": home + "/uv-cache",
        "UV_LINK_MODE": "copy",
        "UV_NO_CONFIG": "1",
        "UV_NO_PROGRESS": "1",
        "UV_PYTHON_DOWNLOADS": "never",
        "PYTHONNOUSERSITE": "1",
        "PYTHONSAFEPATH": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUNBUFFERED": "1",
        "MPLBACKEND": "Agg",
    }
    versions = json.loads((TOOLS / "versions.json").read_bytes())
    selected = inputs(options["records"])
    public_args, seed = arguments(args, selected)
    runtime = options["runtime"]
    report = {
        "schema": SCHEMA, "script": {"path": script, "sha256": digest},
        "args": public_args, "inputs": selected, "seed": seed,
        "arch": os.uname().machine, "image": versions["image"],
        "resources": {k: runtime[k] for k in ("cpus", "memoryMiB", "diskGiB")},
        "python": versions["python"], "uv": versions["uv"],
        "packages": None, "exit": None,
    }
    receipt = save_report(report, expected)
    if checked_script(script) != digest:
        raise ValueError("Script changed before execution")
    result = subprocess.run([
        UV, "run", "--no-project", "--no-config", "--no-env-file",
        "--no-python-downloads", "--no-build", "--no-sources",
        "--default-index", "https://pypi.org/simple",
        "--python", sys.executable, "--script", script, *args,
    ], env=env)
    code = result.returncode
    report["exit"] = code if code >= 0 else 128 - code
    try:
        if checked_script(script) != digest:
            raise ValueError("Script changed during execution")
        report["packages"] = packages(env, script)
    except (ValueError, OSError, subprocess.SubprocessError):
        print("Unable to record installed package versions", file=sys.stderr)
    try:
        save_report(report, receipt)
    except (ValueError, OSError):
        print("Unable to update scratch/" + REPORT, file=sys.stderr)
    return report["exit"]


if __name__ == "__main__":
    try:
        os.umask(0o077)
        sys.exit(run(json.loads(sys.argv[1]), sys.argv[2:]))
    except KeyboardInterrupt:
        sys.exit(130)
    except (UnicodeError, OSError):
        sys.exit("Check the guest tools and regular UTF-8 research files without links")
    except ValueError as exc:
        sys.exit(str(exc))
