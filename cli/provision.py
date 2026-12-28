"""Bootstrap the pinned Linux guest before joining, then verify it as the research user."""

import base64
import fcntl
import grp
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import platform
import pwd
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path("/opt/openswarm")
BIN = ROOT / "bin"
PYTHON = Path("/usr/local/bin/python3.13")
VERSIONS = ROOT / "versions.json"
TOOLS = {"git": "/usr/bin/git", "lfs": "/usr/bin/git-lfs", "rg": "/usr/bin/rg"}
WORK = ("/work", "/work/homes", "/work/homes/mission", "/work/attempts", "/work/fetches")

# PyPI wheel path, SHA-256 of that wheel and SHA-256 of its uv executable.
# Read just the executable. No pip, source builds or package hooks.
WHEELS = {
    "aarch64": (
        "/packages/ae/8c/a980effdb4cb95462184bf2f1973e2d320e62743c904e1f7351177b25297/"
        "uv-0.12.2-py3-none-manylinux_2_28_aarch64.whl",
        "8e2f9faae9ea4fd02d46f0a3a22f0a7d5076aa0046750a3250ec0f3ede8e36aa",
        "a06cf7f09656bfb6ab330f66455af8cb51655bcfe75f89ff3d1041753bb3ebe0",
    ),
    "x86_64": (
        "/packages/a7/fe/a87be2a492440945e745b0dc81aef7fea9730d8194af88d854b7641f5ddf/"
        "uv-0.12.2-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        "3a8d93d1fe019561b70494a8e1332492afb5f14dadc33d5239569d0964164d10",
        "72c5f455cd0e9793910f6a1db255de37b610a36a8db858afa3c72e34668e23e2",
    ),
}


def trusted(path, kind=stat.S_ISREG):
    st = path.lstat()
    if not kind(st.st_mode) or st.st_uid or st.st_mode & 0o022:
        raise SystemExit(f"Unsafe tool or directory at {path}")


def sha(path):
    trusted(path)
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def publish(path, data, mode=0o444):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data)
        os.fchmod(file.fileno(), mode)
    os.replace(file.name, path)


def install_uv(wheel):
    url, archive_hash, tool_hash = wheel
    connection = http.client.HTTPSConnection("files.pythonhosted.org", timeout=60)
    try:
        connection.request("GET", url)
        response = connection.getresponse()
        if response.status != 200:
            raise SystemExit("Unable to download the pinned uv wheel from PyPI")
        archive = response.read(32 * 1024**2 + 1)
    finally:
        connection.close()
    if hashlib.sha256(archive).hexdigest() != archive_hash:
        raise SystemExit("uv wheel digest mismatch")
    with zipfile.ZipFile(io.BytesIO(archive)) as package:
        executable = package.read("uv-0.12.2.data/scripts/uv")
    if hashlib.sha256(executable).hexdigest() != tool_hash:
        raise SystemExit("uv executable digest mismatch")
    publish(BIN / "uv", executable, 0o555)


def packages():
    # Keep APT signature verification and the image's Debian signing keyring.
    # Limit the index to the official HTTPS suites and reject redirects.
    listing = ROOT / "debian.list"
    publish(listing, (
        b"deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] "
        b"https://deb.debian.org/debian trixie main\n"
        b"deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] "
        b"https://deb.debian.org/debian-security trixie-security main\n"
    ))
    apt = ["/usr/bin/apt-get", "-qq", "-o", f"Dir::Etc::sourcelist={listing}",
           "-o", "Dir::Etc::sourceparts=-", "-o", "Acquire::https::AllowRedirect=false",
           "-o", "Acquire::Retries=2", "-o", "Acquire::Languages=none"]
    os.environ["DEBIAN_FRONTEND"] = "noninteractive"
    for args in [
        ["/usr/bin/dpkg", "--configure", "-a"],
        [*apt, "update", "--error-on=any"],
        [*apt, "install", "-y", "--no-install-recommends", "ca-certificates",
         "git", "git-lfs", "ripgrep"],
    ]:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True)
        if result.returncode:
            raise SystemExit("Debian setup failed. " + result.stderr[-500:].decode("utf8", "replace"))


def workspace():
    try:
        grp.getgrnam("swarm")
    except KeyError:
        subprocess.run(["/usr/sbin/groupadd", "--gid", "1000", "swarm"], check=True)
    try:
        pwd.getpwnam("swarm")
    except KeyError:
        subprocess.run(["/usr/sbin/useradd", "--uid", "1000", "--gid", "1000",
                        "--home-dir", "/work/homes/mission", "--no-create-home",
                        "--shell", "/bin/sh", "swarm"], check=True)
    for name in WORK:
        directory = Path(name)
        if not directory.exists():
            directory.mkdir(mode=0o700)
            os.chown(directory, 1000, 1000)
        st = directory.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != 1000 or st.st_gid != 1000:
            raise SystemExit(f"Unsafe workspace at {directory}")


def install(request, wheel, update):
    if os.getuid() != 0:
        raise SystemExit("Guest setup requires the installer identity")
    os.umask(0o022)
    for path in (ROOT.parent, ROOT, BIN):
        if not update:
            path.mkdir(mode=0o755, exist_ok=True)
        trusted(path, stat.S_ISDIR)
    # A CLI can exit while the first installation is still running.
    lock = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if update or VERSIONS.exists():
        trusted(VERSIONS)
        versions = json.loads(VERSIONS.read_bytes())
        if any(versions[key] != request[key] for key in ("image", "python", "uv")):
            raise SystemExit("Guest runtime changed")
        write_helpers(request)
        return
    if Path("/work/repo").exists():
        raise SystemExit("Refusing to provision over existing research")
    packages()
    install_uv(wheel)
    if not (BIN / "python3").is_symlink():
        (BIN / "python3").symlink_to(PYTHON)
    write_helpers(request)
    workspace()
    versions = {
        "image": request["image"],
        "python": platform.python_version(),
        "uv": subprocess.check_output([BIN / "uv", "--version"], text=True).split()[1],
        "sha256": {name: sha(Path(path)) for name, path in TOOLS.items()},
    }
    for name, path in TOOLS.items():
        flag = "version" if name == "lfs" else "--version"
        versions[name] = subprocess.check_output([path, flag], text=True).splitlines()[0]
    publish(VERSIONS, json.dumps(versions).encode())


def write_helpers(request):
    for name, content in request["assets"].items():
        if Path(name).name != name or not name.endswith(".py"):
            raise SystemExit("Invalid guest helper name")
        publish(ROOT / name, base64.b64decode(content, validate=True))


def main():
    mode = sys.argv[1]
    request = json.load(sys.stdin)
    if platform.python_version() != request["python"]:
        raise SystemExit("Unexpected Python version")
    wheel = WHEELS[platform.machine()]
    if mode in ("install", "update"):
        install(request, wheel, mode == "update")
    elif mode == "verify":
        if (os.getuid(), os.getgid()) != (1000, 1000) or 0 in os.getgroups():
            raise SystemExit("Expected an unprivileged research identity")
        for path in (ROOT.parent, ROOT, BIN):
            trusted(path, stat.S_ISDIR)
        if (BIN / "python3").readlink() != PYTHON or sha(BIN / "uv") != wheel[2]:
            raise SystemExit("Unexpected Python or uv executable")
        trusted(PYTHON)
        for name, expected in request["assets"].items():
            if sha(ROOT / name) != expected:
                raise SystemExit(f"Guest helper version changed for {name}. Check the installed release.")
    else:
        raise SystemExit("Unknown setup step")
    trusted(VERSIONS)
    versions = json.loads(VERSIONS.read_bytes())
    for name, expected in versions["sha256"].items():
        if sha(Path(TOOLS[name])) != expected:
            raise SystemExit("Installed tool digest mismatch")
    print(json.dumps(versions))


if __name__ == "__main__":
    main()
