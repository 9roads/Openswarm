"""Trusted launcher. Runs inside SRT with the pinned interpreter in isolated mode."""
import base64
import errno
import http.client
import json
import os
from pathlib import Path
import re
import socket
import sys
import tomllib
from urllib.parse import urlsplit


def check_isolation(options):
    # The CLI module is known to exist and should be invisible in the guest.
    try:
        with open(options["denied"], "rb"):
            raise SystemExit("Sandbox can read outside the investigation")
    except (PermissionError, FileNotFoundError):
        pass
    try:
        with open(__file__, "r+b"):
            raise SystemExit("Sandbox can modify the launcher")
    except OSError as exc:
        if exc.errno not in (errno.EPERM, errno.EACCES, errno.EROFS):
            raise
    endpoint = ("127.0.0.1", options["port"])
    try:
        with socket.create_connection(endpoint, timeout=2):
            raise SystemExit("Sandbox can connect to host loopback")
    except OSError:
        pass
    proxy = os.environ.get("HTTPS_PROXY", "").replace("@localhost:", "@127.0.0.1:")
    url = urlsplit(proxy)
    if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or not url.password:
        raise SystemExit("Expected an authenticated local SRT proxy")
    auth = base64.b64encode(f"{url.username}:{url.password}".encode()).decode()
    conn = http.client.HTTPConnection(url.hostname, url.port, timeout=5)
    try:
        conn.request("CONNECT", "%s:%d" % endpoint, headers={"Proxy-Authorization": "Basic " + auth})
        if conn.getresponse().status != 403:
            raise SystemExit("Sandbox proxy did not refuse loopback")
    finally:
        conn.close()
    return proxy


def check_recipe(script):
    text = Path(script).read_text(encoding="utf-8")
    lines = text.split("\n")
    if len(text) > 128 * 1024 or lines[0] != "# /// script" or text.count("# /// script") != 1:
        raise SystemExit("Start the Python file with a single # /// script dependency block")
    try:
        end = lines.index("# ///", 1)
        if any(not line.startswith("# ") and line != "#" for line in lines[1:end]):
            raise ValueError()
        recipe = tomllib.loads("\n".join(line[2:] for line in lines[1:end]))
    except ValueError:
        raise SystemExit("Invalid inline Python script metadata") from None
    pins = recipe.get("dependencies")
    if set(recipe) - {"requires-python", "dependencies"} or not isinstance(pins, list):
        raise SystemExit("Declare dependencies = [] or exact package pins. No tool or index settings.")
    if not isinstance(recipe.get("requires-python", ""), str):
        raise SystemExit("Invalid requires-python")
    for pin in pins:
        if not isinstance(pin, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*==[0-9][a-zA-Z0-9_.+-]*", pin):
            raise SystemExit("Use exact package pins like numpy==2.3.5 without URLs or local paths")


options = json.loads(os.environ["SWARM_INPUT"])
proxy_url = check_isolation(options)
check_recipe(options["script"])
home = os.environ["HOME"]
env = {
    "PATH": "/usr/bin:/bin",
    "LANG": "en_US.UTF-8",
    "HOME": home,
    "TMPDIR": home + "/tmp",
    "UV_CACHE_DIR": home + "/uv-cache",
    "UV_LINK_MODE": "copy",
    "UV_NO_CONFIG": "1",
    "UV_NO_PROGRESS": "1",
    "UV_PYTHON_DOWNLOADS": "never",
    "PYTHONNOUSERSITE": "1",
    # A peer's sibling module must not shadow a standard or installed package.
    "PYTHONSAFEPATH": "1",
    "PYTHONDONTWRITEBYTECODE": "1",
    "PYTHONUNBUFFERED": "1",
    "MPLBACKEND": "Agg",
    "SSL_CERT_FILE": options["cert"],
    "REQUESTS_CA_BUNDLE": options["cert"],
    "CURL_CA_BUNDLE": options["cert"],
    "HTTPS_PROXY": proxy_url,
    "https_proxy": proxy_url,
    "HTTP_PROXY": proxy_url,
    "http_proxy": proxy_url,
}
uv = options["uv"]
os.execve(uv, [
    uv, "run", "--no-project", "--no-config", "--no-env-file", "--no-python-downloads",
    "--no-build", "--python", sys.executable, "--script", options["script"], *options["args"],
], env)
